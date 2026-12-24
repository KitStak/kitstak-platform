/**
 * Warehouse bills become invoice drafts, on the kitstak seed (docs/ledger/SPEC.md 9.3), as the plain
 * role with the guard on. Skipped when the seed, its warehouse or its approved October bill is not
 * there. Every draft the suite makes is removed at the end.
 *
 * Proves: the note WMS leaves with "Send to Ledger" becomes one draft with the bill's exact cents,
 * one line per consolidated bill line at its adjusted price, dated the period end, for the bill's
 * customer, each line carrying its source key and the operation for Pulse; a second note, or a
 * change that brings nothing new, makes no second draft and redraws nothing (F-119); a form save
 * keeps the source and refuses a new price on a warehouse line; and a bill id from nowhere is skipped
 * without an error.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { dbGuardStatus } from '@/server/db/system';
import { updateInvoiceDraft } from '@/server/domain/invoices';
import { isDomainError } from '@/server/errors';
import { draftWmsBillNow, takeInWmsBills } from './wms-bills';
import type { DomainContext } from './_shared';
import { databaseReady, TEST_DATABASE_URL } from '@/test/db';

/** The seeded October bill of Harbor Roast Collective: four lines. The total varies with the seeded activity. */
const BILL = crypto.randomUUID();
const number = 'QA' + BILL.slice(0, 12);

interface Seed {
  readonly template: string;
  readonly customer: string;
  readonly orgId: string;
  readonly adminId: string;
  readonly billCents: string;
  readonly lineCount: number;
}

async function findSeed(): Promise<Seed | null> {
  if (!(await databaseReady())) return null;
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  try {
    await client.connect();
    const ok = await client.query<{ ok: boolean }>(
      "select to_regclass('wms.billing_reports') is not null and to_regclass('core.wms_tenants') is not null as ok",
    );
    if (!ok.rows[0]?.ok) return null;
    const template = (
      await client.query<{ id: string; client_id: string }>(`select id,client_id from wms.billing_reports
    where bill_number='2611010000000005' and bill_status='Approved' and period_end::text like '2026-10-31%'`)
    ).rows[0];
    if (!template) return null;
    const rows = await client.query<{ org_id: string; admin_id: string; cents: string; lines: number }>(
      `select o.id as org_id, u.id as admin_id,
              (select round(r.total_price::numeric * 100)::bigint::text from wms.billing_reports r where r.id::text = $1 and r.bill_status = 'Approved') as cents,
              (select count(*)::int from wms.billing_report_lines l where l.report_id::text = $1 and not l.is_detail and coalesce(l.adjusted_price, 0) <> 0) as lines
         from core.organization o join core.member m on m.organization_id = o.id join core."user" u on u.id = m.user_id
        where o.slug = 'kitstak' and u.email = 'admin@kitstak.io'
          and exists (select 1 from ledger.member_roles r where r.org_id = o.id and r.user_id = u.id and r.role = 'owner')`,
      [template.id],
    );
    const row = rows.rows[0];
    return row?.cents
      ? {
          template: template.id,
          customer: template.client_id,
          orgId: row.org_id,
          adminId: row.admin_id,
          billCents: row.cents,
          lineCount: row.lines,
        }
      : null;
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const local =
  TEST_DATABASE_URL && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(TEST_DATABASE_URL).hostname);
const seed = local && (await databaseReady()) && (await dbGuardStatus()).ready ? await findSeed() : null;
if (!seed && process.env.REQUIRE_BILL_SEED === '1')
  throw new Error('A local guarded Ledger database with the October WMS seed is required.');

describe.skipIf(!seed)('warehouse bills become invoice drafts on the kitstak seed', () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
  let started: string;
  let automation: DomainContext;
  let admin: DomainContext;
  const q = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
    (await pool.query<T>(text, values)).rows;

  const cleanUp = async () => {
    const ids = (
      await q<{ id: string }>(
        "select id from ledger.invoices where org_id = $1 and source = 'wms' and source_ref = $3 and created_at >= $2",
        [seed!.orgId, started, `wms:bill:${BILL}`],
      )
    ).map((row) => row.id);
    if (ids.length > 0) {
      await q('delete from ledger.invoice_sources where org_id = $1 and invoice_id = any($2::uuid[])', [
        seed!.orgId,
        ids,
      ]);
      await q('delete from ledger.invoice_lines where org_id = $1 and invoice_id = any($2::uuid[])', [
        seed!.orgId,
        ids,
      ]);
      await q('delete from ledger.activity where org_id = $1 and entity_id = any($2::uuid[])', [
        seed!.orgId,
        ids,
      ]);
      await q('delete from ledger.invoices where org_id = $1 and id = any($2::uuid[])', [seed!.orgId, ids]);
    }
    await q(
      "delete from ledger.bridge_events where org_id = $1 and kind in ('wms_bill_sent', 'wms_bill_changed') and target_id in ($3,$4) and created_at >= $2",
      [seed!.orgId, started, BILL, unknownBill],
    );
  };

  const unknownBill = crypto.randomUUID();
  const sendFromWms = (kind: 'wms_bill_sent' | 'wms_bill_changed', target: string = BILL) =>
    q(
      `insert into ledger.bridge_events (org_id, kind, target_id, payload) values ($1, $2, $3, '{}'::jsonb)
       on conflict (org_id, kind, target_id) where processed_at is null do update set updated_at = now()`,
      [seed!.orgId, kind, target],
    );

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    started = (await q<{ now: string }>('select now()::text as now'))[0]!.now;
    // A seed run generates new UUIDs and can already have invoiced the original.
    await q(
      `with copy as (
      insert into wms.billing_reports
      select (jsonb_populate_record(null::wms.billing_reports,to_jsonb(r)||jsonb_build_object('id',$1::text,'bill_number',$2::text,'period_start','2027-01-01T00:00:00.000Z','period_end','2027-01-31T23:59:59.999Z'))).*
      from wms.billing_reports r where id=$3 returning id)
      insert into wms.billing_report_lines
      select (jsonb_populate_record(null::wms.billing_report_lines,to_jsonb(l)||jsonb_build_object('id',gen_random_uuid(),'report_id',copy.id))).*
      from wms.billing_report_lines l cross join copy where l.report_id=$3`,
      [BILL, number, seed!.template],
    );
    automation = {
      orgId: seed!.orgId,
      orgSlug: 'kitstak',
      userId: 'automation',
      userName: 'Ledger',
      orgRole: 'owner',
      actorKind: 'automation',
    };
    admin = {
      orgId: seed!.orgId,
      orgSlug: 'kitstak',
      userId: seed!.adminId,
      userName: 'Admin',
      orgRole: 'member',
      actorKind: 'user',
    };
  });

  afterAll(async () => {
    await cleanUp();
    await q('delete from wms.billing_report_lines where report_id=$1', [BILL]);
    await q('delete from wms.billing_reports where id=$1 and bill_number=$2', [BILL, number]);
    await pool.end();
    vi.unstubAllEnvs();
  });

  const publish = async () => {
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { publishBill } = await import('@kitstak/events');
    return publishBill(drizzle(pool), {
      tenantId: seed!.orgId,
      actorId: null,
      entityVersion: 1,
      payload: {
        billId: BILL,
        billNumber: number,
        customerId: seed!.customer,
        periodStart: '2027-01-01',
        periodEnd: '2027-01-31',
        totalCents: Number(seed!.billCents),
      },
    });
  };
  it('a bill sent from WMS becomes one draft with the exact amounts', async () => {
    const eventId = await publish();
    vi.stubEnv('KITSTAK_BILL_OUTBOX', '1');
    try {
      expect(await takeInWmsBills(automation)).toMatchObject({ drafted: 1, failed: 0 });
      expect(await takeInWmsBills(automation)).toMatchObject({ drafted: 0, failed: 0 });
      expect(
        await q(
          'select attempts, processed_at is not null as done from core.event_deliveries where event_id=$1',
          [eventId],
        ),
      ).toEqual([{ attempts: 0, done: true }]);
    } finally {
      vi.stubEnv('KITSTAK_BILL_OUTBOX', '0');
      await q('delete from core.event_outbox where id=$1', [eventId]);
    }
    const [invoice] = await q<{
      id: string;
      status: string;
      total_cents: string;
      issue_date: string;
      customer_id: string;
      client_id: string;
    }>(
      `select i.id, i.status, i.total_cents::text, i.issue_date::text, i.customer_id::text, r.client_id::text
         from ledger.invoices i join wms.billing_reports r on 'wms:bill:' || r.id::text = i.source_ref
        where i.org_id = $1 and i.source = 'wms' and i.source_ref = $2 and i.deleted_at is null`,
      [seed!.orgId, `wms:bill:${BILL}`],
    );
    expect(invoice).toMatchObject({
      status: 'draft',
      total_cents: seed!.billCents,
      issue_date: '2027-01-31',
    });
    expect(invoice!.customer_id).toBe(invoice!.client_id);
    expect(seed!.lineCount).toBe(4);
    expect(BigInt(seed!.billCents)).toBeGreaterThan(BigInt(0));
    const [source] = await q<{ cents: string }>(
      `select sum(round(adjusted_price::numeric * 100))::text as cents
         from wms.billing_report_lines where report_id=$1 and not is_detail`,
      [seed!.template],
    );
    expect(source!.cents).toBe(seed!.billCents);

    const lines = await q<{
      amount_cents: string;
      source_ref: string;
      amount_from_source: boolean;
      quantity: string;
      price_cents: string;
      operation: string | null;
    }>(
      `select l.amount_cents::text, l.source_ref, l.amount_from_source, l.quantity::text, round(r.adjusted_price::numeric * 100)::text as price_cents,
              (select s.meta ->> 'operationType' from ledger.invoice_sources s where s.org_id = l.org_id and s.active and s.meta ->> 'lineRef' = l.source_ref) as operation
         from ledger.invoice_lines l join wms.billing_report_lines r on 'wms:line:' || r.id::text = l.source_ref
        where l.org_id = $1 and l.invoice_id = $2 order by l.position`,
      [seed!.orgId, invoice!.id],
    );
    expect(lines).toHaveLength(seed!.lineCount);
    for (const line of lines) {
      expect(line.amount_from_source).toBe(true);
      expect(Number(line.quantity)).toBe(1);
      expect(line.amount_cents).toBe(line.price_cents);
      expect(line.operation).toMatch(/\S/);
    }
    expect(lines.reduce((sum, line) => sum + BigInt(line.amount_cents), BigInt(0)).toString()).toBe(
      seed!.billCents,
    );
    const [billSource] = await q<{ n: number }>(
      "select count(*)::int as n from ledger.invoice_sources where org_id = $1 and invoice_id = $2 and source_type = 'wms_bill' and active",
      [seed!.orgId, invoice!.id],
    );
    expect(billSource!.n).toBe(1);
  });

  it('a second send or a change with nothing new keeps the one draft as it is, never a second', async () => {
    const eventId = await publish();
    vi.stubEnv('KITSTAK_BILL_OUTBOX', '1');
    try {
      expect(await takeInWmsBills(automation)).toMatchObject({ drafted: 0, failed: 0 });
      expect(
        await q('select processed_at is not null as done from core.event_deliveries where event_id=$1', [
          eventId,
        ]),
      ).toEqual([{ done: true }]);
    } finally {
      vi.stubEnv('KITSTAK_BILL_OUTBOX', '0');
      await q('delete from core.event_outbox where id=$1', [eventId]);
    }
    await sendFromWms('wms_bill_sent');
    expect(await takeInWmsBills(automation)).toMatchObject({ drafted: 0, failed: 0 });
    await sendFromWms('wms_bill_changed');
    expect(await takeInWmsBills(automation)).toMatchObject({ drafted: 0, failed: 0 });
    const live = await q<{ id: string; total_cents: string }>(
      "select id, total_cents::text from ledger.invoices where org_id = $1 and source = 'wms' and source_ref = $2 and deleted_at is null",
      [seed!.orgId, `wms:bill:${BILL}`],
    );
    expect(live).toHaveLength(1);
    expect(live[0]!.total_cents).toBe(seed!.billCents);
    const again = await draftWmsBillNow(admin, BILL);
    expect(again.kind).toBe('unchanged');
  });

  it('a form save keeps the source and refuses a new price on a warehouse line', async () => {
    const [row] = await q<{ id: string }>(
      "select id from ledger.invoices where org_id = $1 and source = 'wms' and source_ref = $2 and deleted_at is null",
      [seed!.orgId, `wms:bill:${BILL}`],
    );
    const [head] = await q<{
      customer_id: string;
      issue_date: string;
      terms_id: string | null;
      due_date: string;
      version: number;
    }>(
      'select customer_id::text, issue_date::text, terms_id::text, due_date::text, version from ledger.invoices where org_id = $1 and id = $2',
      [seed!.orgId, row!.id],
    );
    const lines = (
      await q<{
        item_id: string | null;
        description: string;
        quantity: string;
        unit_price: string;
        account_id: string;
        service_date: string | null;
      }>(
        'select item_id::text, description, quantity::text, unit_price::text, account_id::text, service_date::text from ledger.invoice_lines where org_id = $1 and invoice_id = $2 order by position',
        [seed!.orgId, row!.id],
      )
    ).map((line) => ({
      itemId: line.item_id,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unit_price,
      accountId: line.account_id,
      taxRateId: null,
      serviceDate: line.service_date,
    }));
    const input = {
      customerId: head!.customer_id,
      issueDate: head!.issue_date,
      termsId: head!.terms_id,
      dueDate: head!.due_date,
      poNumber: null,
      memo: 'Thank you',
      internalNote: null,
      lines,
    };
    await updateInvoiceDraft(admin, row!.id, input, head!.version);
    const [kept] = await q<{ n: number }>(
      'select count(*)::int as n from ledger.invoice_lines where org_id = $1 and invoice_id = $2 and source_ref is not null and amount_from_source',
      [seed!.orgId, row!.id],
    );
    expect(kept!.n).toBe(seed!.lineCount);
    const changed = {
      ...input,
      lines: lines.map((line, index) => (index === 0 ? { ...line, unitPrice: '1.00' } : line)),
    };
    const error = await updateInvoiceDraft(admin, row!.id, changed, head!.version + 1).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(isDomainError(error) && /warehouse bill/.test(error.message)).toBe(true);
  });

  it('a bill from nowhere is skipped without an error', async () => {
    await sendFromWms('wms_bill_sent', unknownBill);
    const run = await takeInWmsBills(automation);
    expect(run.failed).toBe(0);
    expect(run.skipped).toBeGreaterThanOrEqual(1);
  });
});
