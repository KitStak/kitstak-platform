/**
 * F-119: a WMS bill that changes after Ledger drafted or sent its invoice (docs/ledger/SPEC.md 9.3).
 * Each suite org gets its own warehouse schema with the two bill tables Ledger reads, registered in
 * `core.wms_tenants`; the test plays WMS (it writes the bill rows and leaves the notes through the
 * real @kitstak/ledger-bridge) and Ledger runs as the plain role with the guard on.
 *
 * Proves: a bill moved back to Draft keeps its Ledger draft waiting (never sent, even before Ledger
 * took the note in), and approving it again redraws the draft with the new amounts; a cancel or a
 * delete after that removes the draft; a sent invoice is never changed and is listed with the bill
 * number and what changed until a person marks it handled; a change noted while Ledger worked on
 * the bill is not dropped (the latest state wins); and one org's notes never touch another org.
 * Review round: a warehouse Ledger cannot read now (view only, tables away, a failed read) keeps the
 * note pending until a later run flags the sent invoice; a view only Ledger takes nothing in, and the
 * changes WMS noted meanwhile are taken in once it is back; a bill that cannot be read stops the
 * send; and "Mark handled" needs the right to change invoices. Second review round: a bill drafted
 * from the picker and sent before the tick is not flagged by its own approval; a redraw keeps what a
 * person added in Ledger (PO number, notes, a surcharge line) and a note with nothing new redraws
 * nothing; and a send of a draft from a WMS bill holds one connection, so sends at once go out on a
 * pool of one. Third round: a bill renumbered in WMS puts its new number on the draft (its source and
 * the memo that shows it), stops a send until then, and flags a sent invoice only when its memo
 * shows the old number.
 * F-125 (owner review OR-75, a bill is invoiced in one place only): a bill WMS exported to accounting
 * is never drafted (Send to Ledger, the automatic draft, the picker), a later export takes an unsent
 * draft away (and stops its send before Ledger took the note in) and flags a sent invoice; and a
 * draft from a bill holds one connection, so drafts at once go through on a pool of one.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { emitLedgerEvent, wmsBillsInLedger, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { dbGuardStatus } from '@/server/db/system';
import { createGuardedDb, db, narrowToWorkspace } from '@/server/db';
import { asSystem, DB_GUARD_ROLE } from '@/server/db/scope';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { needsYou } from '@/server/domain/home';
import { isDomainError } from '@/server/errors';
import { deleteInvoiceDraft, updateInvoiceDraft } from '@/server/domain/invoices';
import {
  approvedBillsNotDrafted,
  draftWmsBillNow,
  listWmsBillsToDraft,
  markWmsChangeHandled,
  takeInWmsBills,
  wmsBillSchema,
  wmsChangesAfterSending,
} from './wms-bills';
import { expiredBridgeEvent } from './cron';
import { wmsBillsNotInvoiced } from './wms-purchase-orders';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

type Status = 'Draft' | 'Approved' | 'Canceled';
type Change =
  'approved' | 'moved_to_draft' | 'recalculated' | 'renumbered' | 'canceled' | 'deleted' | 'exported';

interface Shop {
  readonly org: TestOrg;
  readonly owner: DomainContext;
  readonly automation: DomainContext;
  readonly schema: string;
  readonly customerId: string;
}

const wmsPool = ready ? new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 3 }) : null;
/** WMS's side of the bridge: a plain node-postgres executor, the way a sibling app writes notes. */
const wmsDb = wmsPool ? (drizzle(wmsPool) as unknown as BridgeExecutor) : null;

async function makeShop(label: string): Promise<Shop> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Bills Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC', wms_auto_draft = false where org_id = $1`, [
    org.orgId,
  ]);
  const schema = `wms_${org.orgId.replace(/-/g, '')}`;
  await org.query(`create schema "${schema}"`);
  for (const table of ['billing_reports', 'billing_report_lines'])
    await org.query(`create table "${schema}"."${table}" (like wms."${table}" including all)`);
  await org.query(`insert into core.wms_tenants (org_id, schema_name, status) values ($1, $2, 'active')`, [
    org.orgId,
    schema,
  ]);
  const customerId = await createCustomer(owner, {
    code: 'HRBR',
    name: 'Harbor Warehouse Client',
    phone: null,
    billingContactName: null,
    billingEmails: ['ap@harbor.example'],
    billingAddress: null,
    termsId: null,
    defaultTaxRateId: null,
    taxExempt: false,
    exemptionNote: null,
    remindersEnabled: true,
    notes: null,
  });
  return {
    org,
    owner,
    automation: { ...owner, userId: 'automation', userName: 'Ledger', actorKind: 'automation' },
    schema,
    customerId,
  };
}

async function closeShop(shop: Shop | undefined): Promise<void> {
  if (!shop) return;
  await shop.org.query('delete from core.wms_tenants where org_id = $1', [shop.org.orgId]).catch(() => null);
  await shop.org.query(`drop schema if exists "${shop.schema}" cascade`).catch(() => null);
  await shop.org.destroy();
}

/** WMS (re)calculates a bill: the header, and new consolidated lines (new ids, as WMS does). */
async function writeBill(
  shop: Shop,
  bill: { id: string; number: string },
  status: Status,
  prices: readonly string[],
): Promise<void> {
  const q = shop.org.query;
  const total = prices.reduce((sum, price) => sum + Math.round(Number(price) * 100), 0) / 100;
  await q(
    `insert into "${shop.schema}".billing_reports (id, contract_id, bill_number, calc_status, client_id, warehouse_id, calculated_at,
            period_start, period_end, bill_status, total_price, currency, exported_to_integration, created_at, updated_at, version)
     values ($1, 'contract-1', $2, 'Successful', $3, 'warehouse-1', now()::text, '2026-11-01T00:00:00.000Z', '2026-11-30T23:59:59.999Z',
             $4, $5, 'USD', false, now()::text, now()::text, 1)
     on conflict (id) do update set bill_status = excluded.bill_status, total_price = excluded.total_price,
             calculated_at = excluded.calculated_at, version = "${shop.schema}".billing_reports.version + 1`,
    [bill.id, bill.number, shop.customerId, status, total],
  );
  await q(`delete from "${shop.schema}".billing_report_lines where report_id = $1`, [bill.id]);
  for (const [index, price] of prices.entries())
    await q(
      `insert into "${shop.schema}".billing_report_lines (id, report_id, fee_name, operation_type, fee_by, charge_by, unit_price, quantity,
              total_price, adjusted_price, is_detail)
       values ($1, $2, $3, 'Storage', 'Unit', 'Unit', $4, 1, $4, $4, false)`,
      [randomUUID(), bill.id, `Fee ${index + 1}`, Number(price)],
    );
}

/** WMS gives the bill a new number in Edit Info. */
async function renumber(shop: Shop, bill: { id: string; number: string }, number: string) {
  await shop.org.query(`update "${shop.schema}".billing_reports set bill_number = $2 where id = $1`, [
    bill.id,
    number,
  ]);
  return { id: bill.id, number };
}

/** WMS exports a bill to accounting (`exported_to_integration`), as its export route does. */
const exportBill = (shop: Shop, billId: string) =>
  shop.org.query(`update "${shop.schema}".billing_reports set exported_to_integration = true where id = $1`, [
    billId,
  ]);

const setStatus = (shop: Shop, billId: string, status: Status) =>
  shop.org.query(`update "${shop.schema}".billing_reports set bill_status = $2 where id = $1`, [
    billId,
    status,
  ]);

/** The note WMS leaves in the transaction of each change (through the real bridge). */
async function note(orgId: string, bill: { id: string; number: string }, change: Change | 'sent') {
  const ok = await emitLedgerEvent(wmsDb!, {
    orgId,
    kind: change === 'sent' ? 'wms_bill_sent' : 'wms_bill_changed',
    targetId: bill.id,
    payload:
      change === 'sent'
        ? { billNumber: bill.number }
        : { billNumber: bill.number, change, changes: [{ change, at: new Date().toISOString() }] },
  });
  expect(ok).toBe(true);
}

interface InvoiceRow {
  id: string;
  status: string;
  number: string | null;
  total_cents: string;
  version: number;
  deleted: boolean;
  flag: string | null;
  lines: string[];
}

async function invoiceFor(shop: Shop, billId: string): Promise<InvoiceRow | undefined> {
  const [row] = await shop.org.query<InvoiceRow>(
    `select i.id, i.status, i.number, i.total_cents::text, i.version, i.deleted_at is not null as deleted, i.source_flag as flag,
            array(select l.amount_cents::text from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id order by l.amount_cents) as lines
       from ledger.invoices i where i.org_id = $1 and i.source = 'wms' and i.source_ref = $2 order by i.created_at desc limit 1`,
    [shop.org.orgId, `wms:bill:${billId}`],
  );
  return row;
}

async function refusal(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return error.message;
    throw error;
  }
}

type Plan = 'full' | 'view_only';

/** Runs `fn` with real plan checks: Ledger and WMS each in full access or view only (trial over). */
async function withPlan(shop: Shop, plan: { ledger: Plan; wms: Plan }, fn: () => Promise<void>) {
  const set = async (module: 'ledger' | 'wms', level: Plan) => {
    await shop.org.query('delete from core.entitlements where org_id = $1 and module = $2', [
      shop.org.orgId,
      module,
    ]);
    await shop.org.query(
      level === 'full'
        ? `insert into core.entitlements (org_id, module, status, source) values ($1, $2, 'active', 'manual')`
        : `insert into core.entitlements (org_id, module, status, source, current_period_end) values ($1, $2, 'trialing', 'trial', now() - interval '1 day')`,
      [shop.org.orgId, module],
    );
  };
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  try {
    await set('ledger', plan.ledger);
    await set('wms', plan.wms);
    clearEntitlementsCache(shop.org.orgId);
    await fn();
  } finally {
    await shop.org.query(`delete from core.entitlements where org_id = $1 and module in ('ledger', 'wms')`, [
      shop.org.orgId,
    ]);
    clearEntitlementsCache(shop.org.orgId);
    vi.unstubAllEnvs();
  }
}

interface NoteRow {
  processed: boolean;
  attempts: number;
  claimed: boolean;
  parked: boolean;
  error: string | null;
}

async function noteFor(shop: Shop, billId: string): Promise<NoteRow | undefined> {
  const [row] = await shop.org.query<NoteRow>(
    `select processed_at is not null as processed, attempts, claimed_until is not null as claimed, parked_at is not null as parked, last_error as error
       from ledger.bridge_events where org_id = $1 and target_id = $2 order by created_at desc limit 1`,
    [shop.org.orgId, billId],
  );
  return row;
}

const newBill = () => ({ id: randomUUID(), number: `26110100${Math.floor(Math.random() * 1e8)}` });

describe.skipIf(!ready)('WMS bill changes after Ledger drafted or sent the invoice (F-119)', () => {
  let shop: Shop;

  beforeAll(async () => {
    shop = await makeShop('wms-changes');
  });
  afterAll(async () => {
    await closeShop(shop);
    await wmsPool?.end();
  });

  /** WMS approves a bill and sends it; Ledger drafts it. */
  async function drafted(prices: readonly string[]) {
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', prices);
    await note(shop.org.orgId, bill, 'sent');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    return bill;
  }

  it('approve, draft, back to Draft, recalculate, approve again: the draft has the new amounts', async () => {
    const bill = await drafted(['100.00', '25.50']);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      status: 'draft',
      total_cents: '12550',
      flag: null,
    });

    await setStatus(shop, bill.id, 'Draft');
    await note(shop.org.orgId, bill, 'moved_to_draft');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ waiting: 1, removed: 0, failed: 0 });
    const waiting = await invoiceFor(shop, bill.id);
    expect(waiting).toMatchObject({ status: 'draft', deleted: false, total_cents: '12550' });
    expect(waiting!.flag).toContain(`WMS bill ${bill.number} was moved back to Draft`);

    await writeBill(shop, bill, 'Draft', ['200.00', '30.25']);
    await note(shop.org.orgId, bill, 'recalculated');
    await takeInWmsBills(shop.automation);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ deleted: false, total_cents: '12550' });

    await setStatus(shop, bill.id, 'Approved');
    await note(shop.org.orgId, bill, 'approved');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      id: waiting!.id,
      status: 'draft',
      deleted: false,
      total_cents: '23025',
      flag: null,
      lines: ['3025', '20000'],
    });
  });

  it('a draft whose bill went back to Draft is never sent, before or after Ledger takes the note in', async () => {
    const bill = await drafted(['80.00']);
    const draft = (await invoiceFor(shop, bill.id))!;

    // WMS moved it back; Ledger's tick has not run yet. The send reads the bill itself.
    await setStatus(shop, bill.id, 'Draft');
    await note(shop.org.orgId, bill, 'moved_to_draft');
    const early = await refusal(sendInvoice(shop.owner, draft.id, { email: false }));
    expect(early).toContain(`WMS bill ${bill.number} was moved back to Draft`);

    await takeInWmsBills(shop.automation);
    const late = await refusal(sendInvoice(shop.owner, draft.id, { email: true }));
    expect(late).toMatch(/^This draft is not sent\. WMS bill \d+ was moved back to Draft/);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'draft', number: null, deleted: false });

    // Approved again with a new total: once Ledger redraws it, it goes out with the new amounts.
    await writeBill(shop, bill, 'Approved', ['95.00']);
    await note(shop.org.orgId, bill, 'approved');
    await takeInWmsBills(shop.automation);
    const sent = await sendInvoice(shop.owner, draft.id, { email: false });
    expect(sent.number).toMatch(/\S/);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', total_cents: '9500' });

    // Moved back, recalculated and approved again before Ledger took any of it in: the new total
    // alone stops the send until the draft is redrawn.
    const quick = await drafted(['70.00']);
    const quickDraft = (await invoiceFor(shop, quick.id))!;
    await writeBill(shop, quick, 'Approved', ['72.00']);
    await note(shop.org.orgId, quick, 'recalculated');
    expect(await refusal(sendInvoice(shop.owner, quickDraft.id, { email: false }))).toBe(
      `WMS bill ${quick.number} changed in WMS since this draft was made, so it is not sent. Ledger redraws this draft from the approved bill when it takes the change in. Open it again then, and send it.`,
    );
    await takeInWmsBills(shop.automation);
    await sendInvoice(shop.owner, quickDraft.id, { email: false });
    expect(await invoiceFor(shop, quick.id)).toMatchObject({ status: 'sent', total_cents: '7200' });
  });

  it('a bill canceled or deleted after it went back to Draft takes its Ledger draft away', async () => {
    const canceled = await drafted(['40.00']);
    await setStatus(shop, canceled.id, 'Draft');
    await note(shop.org.orgId, canceled, 'moved_to_draft');
    await takeInWmsBills(shop.automation);
    expect(await invoiceFor(shop, canceled.id)).toMatchObject({ deleted: false });
    await setStatus(shop, canceled.id, 'Canceled');
    await note(shop.org.orgId, canceled, 'canceled');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ removed: 1, failed: 0 });
    expect(await invoiceFor(shop, canceled.id)).toMatchObject({ deleted: true });

    const deleted = await drafted(['41.00']);
    await setStatus(shop, deleted.id, 'Draft');
    await note(shop.org.orgId, deleted, 'moved_to_draft');
    await takeInWmsBills(shop.automation);
    const held = (await invoiceFor(shop, deleted.id))!;
    expect(held.deleted).toBe(false);
    await shop.org.query(`delete from "${shop.schema}".billing_reports where id = $1`, [deleted.id]);
    await note(shop.org.orgId, deleted, 'deleted');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ removed: 1, failed: 0 });
    expect(await invoiceFor(shop, deleted.id)).toMatchObject({ deleted: true });
    const [why] = await shop.org.query<{ reason: string }>(
      `select meta ->> 'reason' as reason from ledger.activity where org_id = $1 and entity_id = $2 and verb = 'invoice.deleted'`,
      [shop.org.orgId, held.id],
    );
    expect(why!.reason).toBe(`WMS bill ${deleted.number} was deleted in WMS.`);
  });

  it('a sent invoice is never changed; the change is listed with the bill number until marked handled', async () => {
    const bill = await drafted(['300.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    const sent = await sendInvoice(shop.owner, draft.id, { email: false });
    const before = (await invoiceFor(shop, bill.id))!;

    await setStatus(shop, bill.id, 'Draft');
    await note(shop.org.orgId, bill, 'moved_to_draft');
    await writeBill(shop, bill, 'Draft', ['310.00']);
    await note(shop.org.orgId, bill, 'recalculated');
    await setStatus(shop, bill.id, 'Approved');
    await note(shop.org.orgId, bill, 'approved');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, failed: 0 });

    const after = (await invoiceFor(shop, bill.id))!;
    expect(after).toMatchObject({
      status: 'sent',
      number: sent.number,
      total_cents: '30000',
      version: before.version,
      lines: before.lines,
    });
    const changes = await wmsChangesAfterSending(shop.owner);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      invoiceId: draft.id,
      invoiceNumber: sent.number,
      billNumber: bill.number,
    });
    expect(changes[0]!.text).toBe(
      `WMS bill ${bill.number} changed in WMS after invoice ${sent.number} was sent: the bill total is now $310.00, the invoice says $300.00. In WMS it was moved back to Draft, recalculated and approved. The invoice was not changed. Send a credit note or a new invoice for the difference, then mark this handled.`,
    );
    expect(changes[0]!.flaggedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await needsYou(shop.owner)).wmsChangedAfterSending).toBe(1);

    const viewer = await shop.org.member('viewer', 'Bills Viewer');
    expect(await refusal(markWmsChangeHandled(viewer, draft.id))).toMatch(/\S/);
    expect(await wmsChangesAfterSending(shop.owner)).toHaveLength(1);

    await markWmsChangeHandled(shop.owner, draft.id);
    expect(await wmsChangesAfterSending(shop.owner)).toHaveLength(0);
    expect((await needsYou(shop.owner)).wmsChangedAfterSending).toBe(0);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', total_cents: '30000' });
  });

  it('expires only completed receipts older than 90 days, never parked or unfinished notes', async () => {
    const rows = await drizzle(wmsPool!).execute(sql`
      select label from (values
        ('expired', now()-interval '91 days', null),
        ('retained', now()-interval '89 days', null),
        ('parked', null, now()-interval '100 days'),
        ('pending', null, null)
      ) as notes(label, processed_at, parked_at) where ${expiredBridgeEvent}
    `);
    expect(rows.rows).toEqual([{ label: 'expired' }]);
  });

  it.each([
    { attempts: 0, sent: false },
    { attempts: 1, sent: false },
    { attempts: 2, sent: false },
    { attempts: 1, sent: true },
  ])(
    'a stale drain cannot change an invoice or settle a replacement (attempt $attempts, sent $sent)',
    async ({ attempts, sent }) => {
      const bill = await drafted(['50.00']);
      const draft = (await invoiceFor(shop, bill.id))!;
      if (sent) await sendInvoice(shop.owner, draft.id, { email: false });
      const flags = () =>
        shop.org.query(
          "select id from ledger.activity where org_id=$1 and entity_id=$2 and verb='invoice.source_flagged'",
          [shop.org.orgId, draft.id],
        );
      await writeBill(shop, bill, 'Approved', ['60.00']);
      await note(shop.org.orgId, bill, 'recalculated');
      const holder = await wmsPool!.connect();
      let run: Promise<unknown> | undefined;
      try {
        await holder.query('begin');
        await holder.query('select id from ledger.invoices where id=$1 for update', [draft.id]);
        run = takeInWmsBills(shop.automation);
        const deadline = Date.now() + 15_000;
        while (!(await noteFor(shop, bill.id))?.claimed) {
          if (Date.now() > deadline) throw new Error('Ledger never claimed the note');
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        // A superseding note resets attempts under the same lease. Another worker
        // can also replace the lease and get the original attempt number.
        if (attempts === 0) await note(shop.org.orgId, bill, 'recalculated');
        else
          await shop.org.query(
            `update ledger.bridge_events set claimed_at=claimed_at + interval '1 microsecond',
            claimed_until=now()+interval '2 minutes', attempts=$3
          where org_id=$1 and target_id=$2 and processed_at is null`,
            [shop.org.orgId, bill.id, attempts],
          );
      } finally {
        await holder.query('commit').catch(() => null);
        holder.release();
        await run;
      }
      expect(await noteFor(shop, bill.id)).toMatchObject({
        processed: false,
        claimed: attempts > 0,
        attempts,
      });
      expect(await invoiceFor(shop, bill.id)).toMatchObject({ total_cents: '5000', flag: null });
      expect(await flags()).toHaveLength(0);
      if (attempts > 0)
        await shop.org.query(
          `update ledger.bridge_events set claimed_until=now()-interval '1 second'
        where org_id=$1 and target_id=$2 and processed_at is null`,
          [shop.org.orgId, bill.id],
        );
      await takeInWmsBills(shop.automation);
      expect(await noteFor(shop, bill.id)).toMatchObject({ processed: true, attempts: attempts + 1 });
      if (sent) {
        expect(await invoiceFor(shop, bill.id)).toMatchObject({
          total_cents: '5000',
          flag: expect.any(String),
        });
        expect(await flags()).toHaveLength(1);
        await markWmsChangeHandled(shop.owner, draft.id);
      } else {
        expect(await invoiceFor(shop, bill.id)).toMatchObject({ total_cents: '6000' });
      }
    },
  );

  it('parks a crashed fifth attempt without consuming a sixth', async () => {
    const bill = newBill();
    await note(shop.org.orgId, bill, 'sent');
    await shop.org.query(
      `update ledger.bridge_events set attempts=5, claimed_until=now()-interval '1 second'
        where org_id=$1 and target_id=$2`,
      [shop.org.orgId, bill.id],
    );
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ failed: 1 });
    expect(await noteFor(shop, bill.id)).toMatchObject({
      attempts: 5,
      processed: false,
      parked: true,
      claimed: false,
      error: expect.any(String),
    });
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ failed: 0 });
  });

  it('a change WMS notes while Ledger works on the bill is not dropped: the latest state wins', async () => {
    const bill = await drafted(['50.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    await writeBill(shop, bill, 'Approved', ['60.00']);
    await note(shop.org.orgId, bill, 'recalculated');

    // Hold the draft's row so Ledger stops after it read the bill (60.00) and claimed the note.
    const holder = await wmsPool!.connect();
    let run: Promise<unknown> | null = null;
    let change: Promise<void> | null = null;
    try {
      await holder.query('begin');
      await holder.query('select id from ledger.invoices where id = $1 for update', [draft.id]);
      run = takeInWmsBills(shop.automation);
      const deadline = Date.now() + 15_000;
      for (;;) {
        const [waiting] = (
          await wmsPool!.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
                and query ilike '%from ledger.invoices%for update%'`,
          )
        ).rows;
        if (waiting!.n > 0) break;
        if (Date.now() > deadline) throw new Error('Ledger never reached the held row');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // Meanwhile WMS changes the bill again and notes it. Ledger holds the bill row while it drafts
      // (F-125), so the WMS write waits for the draft to commit.
      change = (async () => {
        await writeBill(shop, bill, 'Approved', ['75.00']);
        await note(shop.org.orgId, bill, 'recalculated');
      })();
    } finally {
      await holder.query('commit').catch(() => null);
      holder.release();
    }
    await run;
    await change;
    // The run drew what it had read; the later note stays pending instead of being marked done.
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ total_cents: '6000' });
    const [pending] = await shop.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.bridge_events where org_id = $1 and target_id = $2 and processed_at is null`,
      [shop.org.orgId, bill.id],
    );
    expect(pending!.n).toBe(1);
    await takeInWmsBills(shop.automation);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ total_cents: '7500', deleted: false });
  });

  /** A drafted bill sent as an invoice, then changed in WMS (new total) with its note left. */
  async function sentThenChanged(): Promise<{ bill: { id: string; number: string }; invoiceId: string }> {
    const bill = await drafted(['120.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    await sendInvoice(shop.owner, draft.id, { email: false });
    await writeBill(shop, bill, 'Approved', ['140.00']);
    await note(shop.org.orgId, bill, 'recalculated');
    return { bill, invoiceId: draft.id };
  }

  it('WMS in view only during the tick: the note waits without a try spent, and a later tick flags the invoice', async () => {
    const { bill } = await sentThenChanged();
    await withPlan(shop, { ledger: 'full', wms: 'view_only' }, async () => {
      expect(await takeInWmsBills(shop.automation)).toMatchObject({ deferred: 1, flagged: 0, failed: 0 });
      expect(await noteFor(shop, bill.id)).toMatchObject({ processed: false, attempts: 0, claimed: false });
      expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', flag: null });
    });
    await withPlan(shop, { ledger: 'full', wms: 'full' }, async () => {
      expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, deferred: 0, failed: 0 });
    });
    expect((await invoiceFor(shop, bill.id))!.flag).toContain(`WMS bill ${bill.number} changed in WMS`);
    expect(await noteFor(shop, bill.id)).toMatchObject({ processed: true });
  });

  it('bill tables away or a failed read during the tick: the note stays pending, and a later tick flags the invoice', async () => {
    const { bill } = await sentThenChanged();
    const lines = `"${shop.schema}".billing_report_lines`;
    const head = `"${shop.schema}".billing_reports`;
    await shop.org.query(`alter table ${lines} rename to billing_report_lines_away`);
    try {
      expect(await takeInWmsBills(shop.automation)).toMatchObject({ deferred: 1, flagged: 0, failed: 0 });
      expect(await noteFor(shop, bill.id)).toMatchObject({ processed: false, attempts: 0, claimed: false });
    } finally {
      await shop.org.query(
        `alter table "${shop.schema}".billing_report_lines_away rename to billing_report_lines`,
      );
    }
    await shop.org.query(`alter table ${head} rename column bill_status to bill_status_away`);
    try {
      expect(await takeInWmsBills(shop.automation)).toMatchObject({ failed: 1, flagged: 0 });
      const failed = (await noteFor(shop, bill.id))!;
      expect(failed).toMatchObject({ processed: false, attempts: 1, claimed: false, parked: false });
      expect(failed.error).toMatch(/bill_status/);
    } finally {
      await shop.org.query(`alter table ${head} rename column bill_status_away to bill_status`);
    }
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', flag: null });
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, failed: 0 });
    expect((await invoiceFor(shop, bill.id))!.flag).toContain('the bill total is now $140.00');
  });

  it('a view only Ledger takes nothing in; what WMS noted meanwhile is taken in once Ledger is back', async () => {
    const draftBill = await drafted(['33.00']);
    const sentBill = await drafted(['44.00']);
    await sendInvoice(shop.owner, (await invoiceFor(shop, sentBill.id))!.id, { email: false });
    await withPlan(shop, { ledger: 'view_only', wms: 'full' }, async () => {
      // WMS changes both bills while Ledger is view only and notes each change: it notes them for an
      // org that has or had Ledger, whatever its plan says now (apps/wms/src/server/ledger/bill-changes.ts).
      await writeBill(shop, draftBill, 'Approved', ['35.00']);
      await note(shop.org.orgId, draftBill, 'recalculated');
      await writeBill(shop, sentBill, 'Approved', ['46.00']);
      await note(shop.org.orgId, sentBill, 'recalculated');
      expect(await takeInWmsBills(shop.automation)).toEqual({
        drafted: 0,
        waiting: 0,
        flagged: 0,
        removed: 0,
        skipped: 0,
        deferred: 0,
        failed: 0,
      });
      for (const bill of [draftBill, sentBill])
        expect(await noteFor(shop, bill.id)).toMatchObject({ processed: false, attempts: 0, claimed: false });
      expect(await invoiceFor(shop, draftBill.id)).toMatchObject({ status: 'draft', total_cents: '3300' });
      expect(await invoiceFor(shop, sentBill.id)).toMatchObject({ status: 'sent', flag: null });
    });
    // Ledger is back in full: the notes it held are taken in.
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, flagged: 1, failed: 0 });
    expect(await invoiceFor(shop, draftBill.id)).toMatchObject({ status: 'draft', total_cents: '3500' });
    const sent = (await invoiceFor(shop, sentBill.id))!;
    expect(sent).toMatchObject({ status: 'sent', total_cents: '4400' });
    expect(sent.flag).toContain('the bill total is now $46.00');
    for (const bill of [draftBill, sentBill])
      expect(await noteFor(shop, bill.id)).toMatchObject({ processed: true });
  });

  it('a bill drafted from the picker and sent before the tick is not flagged by its own approval', async () => {
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['150.00']);
    // Approving in WMS left this note; Ledger has not taken it in when a person drafts and sends.
    await note(shop.org.orgId, bill, 'approved');
    const made = await draftWmsBillNow(shop.owner, bill.id);
    if (made.kind !== 'drafted') throw new Error(`not drafted: ${made.kind}`);
    await sendInvoice(shop.owner, made.invoiceId, { email: false });

    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 0, failed: 0 });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      status: 'sent',
      total_cents: '15000',
      flag: null,
    });
    expect(await noteFor(shop, bill.id)).toMatchObject({ processed: true });
    expect((await wmsChangesAfterSending(shop.owner)).map((change) => change.invoiceId)).not.toContain(
      made.invoiceId,
    );

    // A real change after sending is still flagged, and so is a line that changed under the same total.
    await writeBill(shop, bill, 'Approved', ['100.00', '50.00']);
    await note(shop.org.orgId, bill, 'recalculated');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, failed: 0 });
    expect((await invoiceFor(shop, bill.id))!.flag).toContain('The total is still $150.00; check the lines.');
  });

  it('a redraw keeps what a person added in Ledger, and a note with nothing new redraws nothing', async () => {
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['100.00', '20.00']);
    await note(shop.org.orgId, bill, 'approved');
    const made = await draftWmsBillNow(shop.owner, bill.id);
    if (made.kind !== 'drafted') throw new Error(`not drafted: ${made.kind}`);
    const id = made.invoiceId;

    // A person adds a PO number, notes and a surcharge line to the draft.
    const [head] = await shop.org.query<{ customer_id: string; issue_date: string; version: number }>(
      `select customer_id, issue_date::text as issue_date, version from ledger.invoices where id = $1`,
      [id],
    );
    const lines = await shop.org.query<{
      item_id: string | null;
      description: string;
      quantity: string;
      unit_price: string;
      account_id: string;
      service_date: string | null;
    }>(
      `select item_id, description, quantity::text as quantity, unit_price::text as unit_price, account_id, service_date::text as service_date
         from ledger.invoice_lines where invoice_id = $1 order by position`,
      [id],
    );
    await updateInvoiceDraft(
      shop.owner,
      id,
      {
        customerId: head!.customer_id,
        issueDate: head!.issue_date,
        termsId: null,
        dueDate: null,
        poNumber: 'PO-7731',
        memo: 'November storage, as agreed.',
        internalNote: 'Fuel surcharge agreed by phone.',
        lines: [
          ...lines.map((line) => ({
            itemId: line.item_id,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unit_price,
            accountId: line.account_id,
            taxRateId: null,
            serviceDate: line.service_date,
          })),
          {
            itemId: null,
            description: 'Fuel surcharge',
            quantity: '1',
            unitPrice: '12.50',
            accountId: lines[0]!.account_id,
            taxRateId: null,
            serviceDate: null,
          },
        ],
      },
      head!.version,
    );
    const edited = (await invoiceFor(shop, bill.id))!;
    expect(edited).toMatchObject({ total_cents: '13250', lines: ['1250', '2000', '10000'] });

    const headOf = async () =>
      (
        await shop.org.query<{ po_number: string | null; memo: string | null; internal_note: string | null }>(
          `select po_number, memo, internal_note from ledger.invoices where id = $1`,
          [id],
        )
      )[0];

    // Opening the invoice list takes the approval note in: nothing new, so nothing is redrawn.
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 0, failed: 0 });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      version: edited.version,
      total_cents: '13250',
      lines: ['1250', '2000', '10000'],
    });
    expect(await headOf()).toEqual({
      po_number: 'PO-7731',
      memo: 'November storage, as agreed.',
      internal_note: 'Fuel surcharge agreed by phone.',
    });
    expect(await noteFor(shop, bill.id)).toMatchObject({ processed: true });

    // WMS recalculates: the bill lines change, and everything the person added stays.
    await writeBill(shop, bill, 'Approved', ['110.00', '20.00']);
    await note(shop.org.orgId, bill, 'recalculated');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      status: 'draft',
      total_cents: '14250',
      lines: ['1250', '2000', '11000'],
    });
    expect(await headOf()).toEqual({
      po_number: 'PO-7731',
      memo: 'November storage, as agreed.',
      internal_note: 'Fuel surcharge agreed by phone.',
    });
    const [surcharge] = await shop.org.query<{ position: number; source_ref: string | null }>(
      `select position, source_ref from ledger.invoice_lines where invoice_id = $1 and description = 'Fuel surcharge'`,
      [id],
    );
    expect(surcharge).toEqual({ position: 2, source_ref: null });
    // It goes out with the new bill amounts and the surcharge.
    await sendInvoice(shop.owner, id, { email: false });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', total_cents: '14250' });
  });

  it('a bill renumbered in WMS: the draft takes the new number, a sent invoice showing the old one is flagged', async () => {
    const headOf = async (billId: string) =>
      (
        await shop.org.query<{ id: string; memo: string | null; version: number; drawn: string | null }>(
          `select i.id, i.memo, i.version, s.meta ->> 'billNumber' as drawn
             from ledger.invoices i
             join ledger.invoice_sources s on s.invoice_id = i.id and s.source_type = 'wms_bill' and s.active
            where i.org_id = $1 and i.source_ref = $2 and i.deleted_at is null`,
          [shop.org.orgId, `wms:bill:${billId}`],
        )
      )[0]!;

    // A draft: the new number (the old one followed by a 0, so a loose match would not do) stops a
    // send until Ledger takes it in, then the draft shows it and goes out.
    const first = await drafted(['90.00']);
    const drawn = await headOf(first.id);
    expect(drawn.memo).toContain(`WMS bill ${first.number}.`);
    const renamed = await renumber(shop, first, `${first.number}0`);
    await note(shop.org.orgId, renamed, 'renumbered');
    expect(await refusal(sendInvoice(shop.owner, drawn.id, { email: false }))).toBe(
      `WMS bill ${first.number} was renumbered ${renamed.number} in WMS since this draft was made, so it is not sent. Ledger puts the new number on this draft when it takes the change in. Open it again then, and send it.`,
    );
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, flagged: 0, failed: 0 });
    const taken = await headOf(first.id);
    expect(taken.memo).toBe(drawn.memo!.replace(`WMS bill ${first.number}`, `WMS bill ${renamed.number}`));
    expect(taken.drawn).toBe(renamed.number);
    expect(await invoiceFor(shop, first.id)).toMatchObject({
      status: 'draft',
      total_cents: '9000',
      flag: null,
    });
    const sent = await sendInvoice(shop.owner, drawn.id, { email: false });

    // Sent, then renumbered again: the customer's invoice shows the old number, so it is flagged,
    // and nothing on it changes.
    const before = (await invoiceFor(shop, first.id))!;
    const again = await renumber(shop, renamed, `R${first.number}`);
    await note(shop.org.orgId, again, 'renumbered');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, failed: 0 });
    const flagged = (await invoiceFor(shop, first.id))!;
    expect(flagged).toMatchObject({ status: 'sent', total_cents: '9000', version: before.version });
    expect(flagged.flag).toBe(
      `WMS bill ${renamed.number} was renumbered ${again.number} in WMS after invoice ${sent.number} was sent, and the invoice still shows ${renamed.number}. The amounts did not change, so there is nothing to credit. Tell the customer the new number if they match payments to it, then mark this handled.`,
    );
    expect((await headOf(first.id)).memo).toBe(taken.memo);
    expect((await wmsChangesAfterSending(shop.owner)).map((change) => change.invoiceId)).toContain(drawn.id);
    await markWmsChangeHandled(shop.owner, drawn.id);

    // A sent invoice whose memo a person rewrote does not show the number: nothing to flag.
    const quiet = await drafted(['91.00']);
    const quietHead = await headOf(quiet.id);
    await shop.org.query(`update ledger.invoices set memo = 'November storage.' where id = $1`, [
      quietHead.id,
    ]);
    await sendInvoice(shop.owner, quietHead.id, { email: false });
    await note(shop.org.orgId, await renumber(shop, quiet, `Q${quiet.number}`), 'renumbered');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 0, failed: 0 });
    expect(await invoiceFor(shop, quiet.id)).toMatchObject({ status: 'sent', flag: null });

    // Renumbered and recalculated together: the draft is redrawn with the new amounts and number.
    const both = await drafted(['92.00']);
    const bothHead = await headOf(both.id);
    const bothNew = await renumber(shop, both, `B${both.number}`);
    await writeBill(shop, bothNew, 'Approved', ['93.00']);
    await note(shop.org.orgId, bothNew, 'renumbered');
    await note(shop.org.orgId, bothNew, 'recalculated');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    expect(await invoiceFor(shop, both.id)).toMatchObject({
      status: 'draft',
      total_cents: '9300',
      flag: null,
    });
    const redrawn = await headOf(both.id);
    expect(redrawn.memo).toBe(
      bothHead.memo!.replace(`WMS bill ${both.number}`, `WMS bill ${bothNew.number}`),
    );
    expect(redrawn.drawn).toBe(bothNew.number);
  });

  it('a send holds one connection: three drafts from WMS bills go out at once on a pool of one', async () => {
    const bills = [await drafted(['10.00']), await drafted(['11.00']), await drafted(['12.00'])];
    const ids: string[] = [];
    for (const bill of bills) ids.push((await invoiceFor(shop, bill.id))!.id);
    // Ledger's handle on a pool of one connection (DB_POOL_MAX=1), owner work on the same pool.
    const slot = globalThis as { __kitstakLedgerGuardedDb?: unknown };
    const before = slot.__kitstakLedgerGuardedDb;
    const one = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1, connectionTimeoutMillis: 3_000 });
    slot.__kitstakLedgerGuardedDb = createGuardedDb(one);
    try {
      const sent = await Promise.all(ids.map((id) => sendInvoice(shop.owner, id, { email: false })));
      expect(sent.every((result) => /\S/.test(result.number))).toBe(true);
    } finally {
      slot.__kitstakLedgerGuardedDb = before;
      await one.end();
    }
    for (const bill of bills) expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent' });
  });

  it('the send transaction reads WMS as the owner, then runs as the plain role of its workspace only', async () => {
    const seen = await asSystem('test: the send transaction of a WMS draft', () =>
      db.transaction(async (tx) => {
        const owner = (await tx.execute<{ role: string }>(sql`select current_user::text as role`)).rows[0]!;
        await narrowToWorkspace(tx, shop.org.orgId);
        const after = (
          await tx.execute<{ role: string; org: string | null }>(
            sql`select current_user::text as role, nullif(current_setting('ledger.org_id', true), '') as org`,
          )
        ).rows[0]!;
        // Another org's rows are out of reach from here on.
        const others = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from ledger.invoices where org_id <> ${shop.org.orgId}::uuid`,
        );
        return { owner: owner.role, after, others: others.rows[0]!.n };
      }),
    );
    expect(seen.owner).not.toBe(DB_GUARD_ROLE);
    expect(seen.after).toEqual({ role: DB_GUARD_ROLE, org: shop.org.orgId });
    expect(seen.others).toBe(0);
  });

  it('a bill that cannot be read stops the send', async () => {
    const bill = await drafted(['64.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    const head = `"${shop.schema}".billing_reports`;
    await shop.org.query(`alter table ${head} rename column total_price to total_price_away`);
    try {
      expect(await refusal(sendInvoice(shop.owner, draft.id, { email: false }))).toBe(
        `Ledger could not read WMS bill ${bill.number} in WMS just now, so this draft is not sent. Try again in a minute.`,
      );
    } finally {
      await shop.org.query(`alter table ${head} rename column total_price_away to total_price`);
    }
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'draft', number: null });
    await sendInvoice(shop.owner, draft.id, { email: false });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent' });
  });

  it('a bill exported to accounting is never drafted: not by Send to Ledger, the automatic draft or by hand (F-125)', async () => {
    const exported = newBill();
    await writeBill(shop, exported, 'Approved', ['88.00']);
    await exportBill(shop, exported.id);
    const open = newBill();
    await writeBill(shop, open, 'Approved', ['12.00']);

    // Send to Ledger, taken in on the tick.
    await note(shop.org.orgId, exported, 'sent');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 0, skipped: 1, failed: 0 });
    expect(await invoiceFor(shop, exported.id)).toBeUndefined();

    // The automatic draft drafts the open bill and leaves the exported one alone.
    expect(await approvedBillsNotDrafted(shop.owner)).not.toContain(exported.id);
    await shop.org.query(`update ledger.settings set wms_auto_draft = true where org_id = $1`, [
      shop.org.orgId,
    ]);
    try {
      await takeInWmsBills(shop.automation);
    } finally {
      await shop.org.query(`update ledger.settings set wms_auto_draft = false where org_id = $1`, [
        shop.org.orgId,
      ]);
    }
    expect(await invoiceFor(shop, exported.id)).toBeUndefined();
    expect(await invoiceFor(shop, open.id)).toMatchObject({ status: 'draft', total_cents: '1200' });

    // The picker lists it as exported, with nothing to do; a draft by hand is refused, naming why.
    const picker = (await listWmsBillsToDraft(shop.owner))!;
    expect(picker.find((bill) => bill.id === exported.id)).toMatchObject({
      exported: true,
      totalCents: '8800',
    });
    // The bills Ledger may draft come first.
    expect(picker.slice(picker.findIndex((bill) => bill.exported)).every((bill) => bill.exported)).toBe(true);
    expect(await draftWmsBillNow(shop.owner, exported.id)).toEqual({
      kind: 'skipped',
      reason: `WMS bill ${exported.number} was exported to accounting in WMS, so Ledger does not draft it. A bill is invoiced in one place only.`,
    });
    expect(await invoiceFor(shop, exported.id)).toBeUndefined();

    // A later change in WMS does not bring it to Ledger either, and the close check does not ask for it.
    await note(shop.org.orgId, exported, 'approved');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 0, skipped: 1, failed: 0 });
    expect(await invoiceFor(shop, exported.id)).toBeUndefined();
    const notInvoiced = (await wmsBillsNotInvoiced(shop.owner, '2026-11')) ?? [];
    expect(notInvoiced.map((bill) => bill.id)).not.toContain(exported.id);
  });

  it('an export that holds the bill makes the draft wait, and then the draft sees it exported (F-125)', async () => {
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['66.00']);
    await note(shop.org.orgId, bill, 'sent');
    // WMS's export: the bill row locked, then the Ledger check, then the stamp (not committed yet).
    const exporter = await wmsPool!.connect();
    let run: Promise<unknown> | null = null;
    try {
      await exporter.query('begin');
      await exporter.query(`select id from "${shop.schema}".billing_reports where id = $1 for update`, [
        bill.id,
      ]);
      run = takeInWmsBills(shop.automation);
      const deadline = Date.now() + 15_000;
      for (;;) {
        const [waiting] = (
          await wmsPool!.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'
                and query ilike '%billing_reports%for share%'`,
          )
        ).rows;
        if (waiting!.n > 0) break;
        if (Date.now() > deadline) throw new Error('Ledger never waited for the bill');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await exporter.query(
        `update "${shop.schema}".billing_reports set exported_to_integration = true where id = $1`,
        [bill.id],
      );
    } finally {
      await exporter.query('commit').catch(() => null);
      exporter.release();
    }
    expect(await run).toMatchObject({ drafted: 0, skipped: 1, failed: 0 });
    expect(await invoiceFor(shop, bill.id)).toBeUndefined();
  });

  it('a draft that holds the bill makes the export wait, and then the export finds the draft (F-125)', async () => {
    const template = (await invoiceFor(shop, (await drafted(['9.00'])).id))!;
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['77.00']);
    /** Sessions waiting on a lock whose query matches `pattern`. */
    const waitingOn = async (pattern: string, what: string) => {
      const deadline = Date.now() + 15_000;
      for (;;) {
        const [row] = (
          await wmsPool!.query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike $1`,
            [pattern],
          )
        ).rows;
        if (row!.n > 0) return;
        if (Date.now() > deadline) throw new Error(`${what} never waited`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    // Pause Ledger's draft after it read the bill FOR SHARE: an uncommitted invoice row with the
    // bill's source key makes its insert wait.
    const blocker = await wmsPool!.connect();
    let drafting: Promise<{ kind: string }> | null = null;
    let exporting: Promise<unknown> | null = null;
    try {
      await blocker.query('begin');
      await blocker.query(
        `insert into ledger.invoices
         select (jsonb_populate_record(null::ledger.invoices, to_jsonb(i) || jsonb_build_object('id', gen_random_uuid(), 'source_ref', $3::text))).*
           from ledger.invoices i where i.org_id = $1 and i.id = $2`,
        [shop.org.orgId, template.id, `wms:bill:${bill.id}`],
      );
      drafting = draftWmsBillNow(shop.owner, bill.id);
      await waitingOn('%into "ledger"."invoices"%', 'The draft');
      // WMS's export, the way it runs: lock the bill, ask Ledger (the real bridge read), then stamp it.
      exporting = wmsDb!.transaction(async (tx) => {
        await tx.execute(
          sql`select id from ${sql.identifier(shop.schema)}.billing_reports where id = ${bill.id} for update`,
        );
        const asked = await wmsBillsInLedger(tx as unknown as BridgeExecutor, shop.org.orgId, [bill.id]);
        if (asked.available && !asked.held[bill.id])
          await tx.execute(
            sql`update ${sql.identifier(shop.schema)}.billing_reports set exported_to_integration = true where id = ${bill.id}`,
          );
        return asked;
      });
      await waitingOn('%billing_reports%for update%', 'The export');
    } finally {
      await blocker.query('rollback').catch(() => null);
      blocker.release();
    }
    expect(await drafting).toMatchObject({ kind: 'drafted' });
    expect(await exporting).toEqual({ available: true, held: { [bill.id]: { draft: true } } });
    const [stamp] = await shop.org.query<{ exported: boolean }>(
      `select exported_to_integration as exported from "${shop.schema}".billing_reports where id = $1`,
      [bill.id],
    );
    expect(stamp!.exported).toBe(false);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({
      status: 'draft',
      deleted: false,
      total_cents: '7700',
    });
  });

  it('a later export takes an unsent draft away, stops its send, and flags a sent invoice (F-125)', async () => {
    const draftBill = await drafted(['55.00']);
    const draft = (await invoiceFor(shop, draftBill.id))!;
    await exportBill(shop, draftBill.id);
    await note(shop.org.orgId, draftBill, 'exported');
    // Before Ledger takes the note in, the send reads the bill itself.
    expect(await refusal(sendInvoice(shop.owner, draft.id, { email: false }))).toBe(
      `WMS bill ${draftBill.number} was exported to accounting in WMS, so this draft is not sent. A bill is invoiced in one place only: delete this draft.`,
    );
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ removed: 1, drafted: 0, failed: 0 });
    expect(await invoiceFor(shop, draftBill.id)).toMatchObject({ id: draft.id, deleted: true, number: null });
    const [why] = await shop.org.query<{ reason: string }>(
      `select meta ->> 'reason' as reason from ledger.activity where org_id = $1 and entity_id = $2 and verb = 'invoice.deleted'`,
      [shop.org.orgId, draft.id],
    );
    expect(why!.reason).toBe(`WMS bill ${draftBill.number} was exported to accounting in WMS.`);
    // Sent to Ledger again: still not drafted.
    await note(shop.org.orgId, draftBill, 'sent');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 0, skipped: 1 });

    const sentBill = await drafted(['90.00']);
    const toSend = (await invoiceFor(shop, sentBill.id))!;
    const sent = await sendInvoice(shop.owner, toSend.id, { email: false });
    const before = (await invoiceFor(shop, sentBill.id))!;
    await exportBill(shop, sentBill.id);
    await note(shop.org.orgId, sentBill, 'exported');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ flagged: 1, removed: 0, failed: 0 });
    expect(await invoiceFor(shop, sentBill.id)).toMatchObject({
      status: 'sent',
      number: sent.number,
      total_cents: '9000',
      version: before.version,
      deleted: false,
    });
    const flagged = (await wmsChangesAfterSending(shop.owner)).find((row) => row.invoiceId === toSend.id);
    expect(flagged?.text).toBe(
      `WMS bill ${sentBill.number} was exported to accounting in WMS after invoice ${sent.number} was sent, so it may be invoiced twice. The invoice was not changed. Credit this invoice or take the bill out of the accounting system, then mark this handled.`,
    );
    await markWmsChangeHandled(shop.owner, toSend.id);
  });

  it('a draft holds one connection: take in, automatic drafts and a draft by hand go through at once on a pool of one (F-125)', async () => {
    // A note for a new bill, a change to a bill already drafted, an approved bill for the automatic
    // draft, and one a person drafts by hand at the same moment.
    const changed = await drafted(['14.00']);
    const sentBill = newBill();
    await writeBill(shop, sentBill, 'Approved', ['13.00']);
    await note(shop.org.orgId, sentBill, 'sent');
    await writeBill(shop, changed, 'Approved', ['14.50']);
    await note(shop.org.orgId, changed, 'recalculated');
    const auto = newBill();
    await writeBill(shop, auto, 'Approved', ['15.00']);
    const byHand = newBill();
    await writeBill(shop, byHand, 'Approved', ['16.00']);
    await shop.org.query(`update ledger.settings set wms_auto_draft = true where org_id = $1`, [
      shop.org.orgId,
    ]);
    // Ledger's handle on a pool of one connection (DB_POOL_MAX=1), owner work on the same pool.
    const slot = globalThis as { __kitstakLedgerGuardedDb?: unknown };
    const before = slot.__kitstakLedgerGuardedDb;
    const one = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1, connectionTimeoutMillis: 3_000 });
    slot.__kitstakLedgerGuardedDb = createGuardedDb(one);
    try {
      const [run, made] = await Promise.all([
        takeInWmsBills(shop.automation),
        draftWmsBillNow(shop.owner, byHand.id),
      ]);
      expect(run.failed).toBe(0);
      expect(made.kind).toBe('drafted');
    } finally {
      slot.__kitstakLedgerGuardedDb = before;
      await one.end();
      await shop.org.query(`update ledger.settings set wms_auto_draft = false where org_id = $1`, [
        shop.org.orgId,
      ]);
    }
    expect(await invoiceFor(shop, sentBill.id)).toMatchObject({ status: 'draft', total_cents: '1300' });
    expect(await invoiceFor(shop, changed.id)).toMatchObject({ status: 'draft', total_cents: '1450' });
    expect(await invoiceFor(shop, auto.id)).toMatchObject({ status: 'draft', total_cents: '1500' });
    expect(await invoiceFor(shop, byHand.id)).toMatchObject({ status: 'draft', total_cents: '1600' });
  });

  it('WMS in view only (CR-4): Connected apps still finds it, but no bill is drafted and no draft from one is sent', async () => {
    const bill = await drafted(['52.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    const other = newBill();
    await writeBill(shop, other, 'Approved', ['9.00']);
    await withPlan(shop, { ledger: 'full', wms: 'view_only' }, async () => {
      // A display read finds a view only WMS; anything that writes into Ledger from a bill does not.
      expect(await wmsBillSchema(shop.owner, 'read')).toBe(shop.schema);
      expect(await wmsBillSchema(shop.owner)).toBeNull();
      expect(await wmsBillSchema(shop.owner, 'write')).toBeNull();
      expect(await draftWmsBillNow(shop.owner, other.id)).toMatchObject({ kind: 'deferred' });
      expect(await invoiceFor(shop, other.id)).toBeUndefined();
      expect(await refusal(sendInvoice(shop.owner, draft.id, { email: false }))).toBe(
        'This draft was made from a WMS bill, and KitStak WMS is not in full access for this workspace now (view only or not in the plan), so Ledger does not send it. Send it once WMS is back in full access, or delete the draft and make the invoice by hand.',
      );
      expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'draft', number: null });
    });
    await withPlan(shop, { ledger: 'full', wms: 'full' }, async () => {
      expect(await wmsBillSchema(shop.owner)).toBe(shop.schema);
      await sendInvoice(shop.owner, draft.id, { email: false });
    });
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', total_cents: '5200' });
  });

  it('drafts of one bill racing each other make one invoice with one set of lines', async () => {
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['18.00', '7.25']);
    await note(shop.org.orgId, bill, 'sent');
    // "Draft invoice" twice from the picker and the tick taking in Send to Ledger, all at once.
    const results = await Promise.all([
      draftWmsBillNow(shop.owner, bill.id),
      draftWmsBillNow(shop.owner, bill.id),
      takeInWmsBills(shop.automation),
    ]);
    const kinds = results.slice(0, 2).map((result) => (result as { kind: string }).kind);
    const tick = results[2] as { drafted: number };
    expect(kinds.filter((kind) => kind === 'drafted').length + tick.drafted).toBe(1);
    const [counts] = await shop.org.query<{ invoices: number; lines: number; sources: number }>(
      `select (select count(*)::int from ledger.invoices where org_id = $1 and source = 'wms' and source_ref = $2 and deleted_at is null) as invoices,
              (select count(*)::int from ledger.invoice_lines l join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
                where i.org_id = $1 and i.source_ref = $2 and i.deleted_at is null) as lines,
              (select count(*)::int from ledger.invoice_sources where org_id = $1 and source_type = 'wms_bill' and source_ref = $2 and active) as sources`,
      [shop.org.orgId, `wms:bill:${bill.id}`],
    );
    expect(counts).toEqual({ invoices: 1, lines: 2, sources: 1 });
    // A later draft by hand finds it on a draft already and makes nothing.
    expect(await draftWmsBillNow(shop.owner, bill.id)).toMatchObject({ kind: 'unchanged' });
    const [again] = await shop.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.invoices where org_id = $1 and source = 'wms' and source_ref = $2 and deleted_at is null`,
      [shop.org.orgId, `wms:bill:${bill.id}`],
    );
    expect(again!.n).toBe(1);
    // Whatever the timing, the database holds the line: a second live invoice for the bill is refused.
    const copy = shop.org.query(
      `insert into ledger.invoices
       select (jsonb_populate_record(null::ledger.invoices, to_jsonb(i) || jsonb_build_object('id', gen_random_uuid()))).*
         from ledger.invoices i where i.org_id = $1 and i.source = 'wms' and i.source_ref = $2 and i.deleted_at is null`,
      [shop.org.orgId, `wms:bill:${bill.id}`],
    );
    await expect(copy).rejects.toMatchObject({ code: '23505', constraint: 'invoices_source_ref_key' });
  });

  it('amounts are whole cents end to end: lines add up to the invoice, and the invoice to the WMS bill', async () => {
    /** Bill total in WMS, the invoice's stored totals, its line amounts and the drawn source, all in cents. */
    async function reconcile(bill: { id: string }) {
      const [wms] = await shop.org.query<{ cents: string }>(
        `select round(total_price::numeric * 100)::bigint::text as cents from "${shop.schema}".billing_reports where id = $1`,
        [bill.id],
      );
      const [row] = await shop.org.query<{
        subtotal: string;
        tax: string;
        total: string;
        balance: string;
        line_sum: string;
        drawn: string;
        types: string[];
      }>(
        `select i.subtotal_cents::text as subtotal, i.tax_cents::text as tax, i.total_cents::text as total, i.balance_cents::text as balance,
                (select coalesce(sum(l.amount_cents), 0)::text from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id) as line_sum,
                (select s.meta ->> 'totalCents' from ledger.invoice_sources s where s.org_id = i.org_id and s.invoice_id = i.id and s.source_type = 'wms_bill' and s.active) as drawn,
                array(select format_type(case when t.typbasetype = 0 then t.oid else t.typbasetype end, null)
                        from (values (pg_typeof(i.total_cents)),
                                     ((select pg_typeof(l.amount_cents) from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id limit 1))) v(oid)
                        join pg_type t on t.oid = v.oid) as types
           from ledger.invoices i where i.org_id = $1 and i.source = 'wms' and i.source_ref = $2 and i.deleted_at is null`,
        [shop.org.orgId, `wms:bill:${bill.id}`],
      );
      expect(row!.types).toEqual(['bigint', 'bigint']);
      expect(row!.tax).toBe('0');
      expect(row!.line_sum).toBe(row!.subtotal);
      expect(row!.total).toBe(row!.subtotal);
      expect(row!.total).toBe(wms!.cents);
      expect(row!.drawn).toBe(wms!.cents);
      return row!;
    }
    const bill = await drafted(['1234.56', '0.01', '33.33', '999.99']);
    expect(await reconcile(bill)).toMatchObject({ total: '226789', balance: '226789' });

    // Back to Draft, recalculated to other odd cents, approved again: the redraw reconciles too.
    await setStatus(shop, bill.id, 'Draft');
    await note(shop.org.orgId, bill, 'moved_to_draft');
    await writeBill(shop, bill, 'Draft', ['0.07', '19.99', '100.10']);
    await note(shop.org.orgId, bill, 'recalculated');
    await setStatus(shop, bill.id, 'Approved');
    await note(shop.org.orgId, bill, 'approved');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    expect(await reconcile(bill)).toMatchObject({ total: '12016', balance: '12016' });

    // Sent, it posts the same cents.
    const draft = (await invoiceFor(shop, bill.id))!;
    await sendInvoice(shop.owner, draft.id, { email: false });
    expect(await reconcile(bill)).toMatchObject({ total: '12016', balance: '12016' });
  });

  it('a bill changed in WMS with no note waiting: the send says to draft it again, and that works', async () => {
    // An old bill stored with an exclusive period end, drafted as it was.
    const bill = newBill();
    await writeBill(shop, bill, 'Approved', ['42.00']);
    await shop.org.query(
      `update "${shop.schema}".billing_reports set period_end = '2026-12-01T00:00:00.000Z' where id = $1`,
      [bill.id],
    );
    await note(shop.org.orgId, bill, 'sent');
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 1, failed: 0 });
    const draft = (await invoiceFor(shop, bill.id))!;
    // The WMS clean up (normalizeBillingReports) moves the end back a day and leaves no note.
    await shop.org.query(
      `update "${shop.schema}".billing_reports set period_end = '2026-11-30T23:59:59.999Z' where id = $1`,
      [bill.id],
    );
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ drafted: 0, failed: 0 });
    expect(await refusal(sendInvoice(shop.owner, draft.id, { email: false }))).toBe(
      `WMS bill ${bill.number} changed in WMS since this draft was made, so it is not sent. Delete this draft, then draft the bill again with From WMS on the Invoices page, so the invoice says what the bill says now.`,
    );
    // The way out the message gives: delete the draft, draft the bill again, send.
    await deleteInvoiceDraft(shop.owner, draft.id);
    expect(await draftWmsBillNow(shop.owner, bill.id)).toMatchObject({ kind: 'drafted' });
    const again = (await invoiceFor(shop, bill.id))!;
    expect(again.id).not.toBe(draft.id);
    const sent = await sendInvoice(shop.owner, again.id, { email: false });
    expect(sent.number).toMatch(/\S/);
    expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'sent', total_cents: '4200' });

    // With a note waiting, the send still says Ledger redraws it, and the next tick does.
    const noted = await drafted(['43.00']);
    const notedDraft = (await invoiceFor(shop, noted.id))!;
    await writeBill(shop, noted, 'Approved', ['44.00']);
    await note(shop.org.orgId, noted, 'recalculated');
    expect(await refusal(sendInvoice(shop.owner, notedDraft.id, { email: false }))).toContain(
      'Ledger redraws this draft from the approved bill when it takes the change in.',
    );
    await takeInWmsBills(shop.automation);
    await sendInvoice(shop.owner, notedDraft.id, { email: false });
    expect(await invoiceFor(shop, noted.id)).toMatchObject({ status: 'sent', total_cents: '4400' });
  });

  it('Mark handled clears only a flag on an invoice from WMS', async () => {
    const bill = await drafted(['31.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    await sendInvoice(shop.owner, draft.id, { email: false });
    // The same flag columns on an invoice that did not come from WMS.
    await shop.org.query(
      `update ledger.invoices set source = 'manual', source_flag = 'Not from WMS', source_flagged_at = now() where org_id = $1 and id = $2`,
      [shop.org.orgId, draft.id],
    );
    try {
      expect(await refusal(markWmsChangeHandled(shop.owner, draft.id))).toMatch(/\S/);
      const [row] = await shop.org.query<{ cleared: boolean }>(
        `select source_flag_cleared_at is not null as cleared from ledger.invoices where org_id = $1 and id = $2`,
        [shop.org.orgId, draft.id],
      );
      expect(row!.cleared).toBe(false);
    } finally {
      await shop.org.query(
        `update ledger.invoices set source = 'wms', source_flag = null, source_flagged_at = null where org_id = $1 and id = $2`,
        [shop.org.orgId, draft.id],
      );
    }
  });

  it("one org's notes never touch another org's invoices", async () => {
    const other = await makeShop('wms-changes-other');
    try {
      const bill = await drafted(['20.00']);
      const draft = (await invoiceFor(shop, bill.id))!;
      await setStatus(shop, bill.id, 'Draft');
      // A note for this bill under the other org (its warehouse does not have the bill), and this org's own.
      await note(other.org.orgId, bill, 'deleted');
      await note(shop.org.orgId, bill, 'moved_to_draft');

      expect(await takeInWmsBills(shop.automation)).toMatchObject({ waiting: 1, removed: 0, failed: 0 });
      const [othersNote] = await shop.org.query<{ processed: boolean; attempts: number }>(
        `select processed_at is not null as processed, attempts from ledger.bridge_events where org_id = $1 and target_id = $2`,
        [other.org.orgId, bill.id],
      );
      expect(othersNote).toEqual({ processed: false, attempts: 0 });

      expect(await takeInWmsBills(other.automation)).toMatchObject({ removed: 0, skipped: 1, failed: 0 });
      const held = (await invoiceFor(shop, bill.id))!;
      expect(held).toMatchObject({ id: draft.id, deleted: false, status: 'draft' });
      expect(held.flag).toContain('moved back to Draft');
      const [count] = await other.org.query<{ n: number }>(
        'select count(*)::int as n from ledger.invoices where org_id = $1',
        [other.org.orgId],
      );
      expect(count!.n).toBe(0);
    } finally {
      await closeShop(other);
    }
  });
});
