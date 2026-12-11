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
 * note pending until a later run flags the sent invoice; a view only Ledger takes nothing in; a bill
 * that cannot be read stops the send; and "Mark handled" needs the right to change invoices.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { emitLedgerEvent, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { needsYou } from '@/server/domain/home';
import { isDomainError } from '@/server/errors';
import { markWmsChangeHandled, takeInWmsBills, wmsChangesAfterSending } from './wms-bills';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

type Status = 'Draft' | 'Approved' | 'Canceled';
type Change = 'approved' | 'moved_to_draft' | 'recalculated' | 'canceled' | 'deleted';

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

  it('a change WMS notes while Ledger works on the bill is not dropped: the latest state wins', async () => {
    const bill = await drafted(['50.00']);
    const draft = (await invoiceFor(shop, bill.id))!;
    await writeBill(shop, bill, 'Approved', ['60.00']);
    await note(shop.org.orgId, bill, 'recalculated');

    // Hold the draft's row so Ledger stops after it read the bill (60.00) and claimed the note.
    const holder = await wmsPool!.connect();
    let run: Promise<unknown> | null = null;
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
      // Meanwhile WMS changes the bill again and notes it.
      await writeBill(shop, bill, 'Approved', ['75.00']);
      await note(shop.org.orgId, bill, 'recalculated');
    } finally {
      await holder.query('commit').catch(() => null);
      holder.release();
    }
    await run;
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

  it('a view only Ledger takes nothing in: the draft and the note stay as they are', async () => {
    const bill = await drafted(['33.00']);
    await setStatus(shop, bill.id, 'Draft');
    await note(shop.org.orgId, bill, 'moved_to_draft');
    await withPlan(shop, { ledger: 'view_only', wms: 'full' }, async () => {
      expect(await takeInWmsBills(shop.automation)).toEqual({
        drafted: 0,
        waiting: 0,
        flagged: 0,
        removed: 0,
        skipped: 0,
        deferred: 0,
        failed: 0,
      });
      expect(await noteFor(shop, bill.id)).toMatchObject({ processed: false, attempts: 0, claimed: false });
      expect(await invoiceFor(shop, bill.id)).toMatchObject({ status: 'draft', flag: null });
    });
    expect(await takeInWmsBills(shop.automation)).toMatchObject({ waiting: 1 });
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
