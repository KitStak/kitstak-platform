/**
 * A job that earns from its client's warehouse bill (SPEC 4.8, fix F-08), through the warehouse
 * sync, against the local database. The throwaway org gets its own tiny warehouse schema
 * (`wms_<org hex>`, only the tables and columns the readers need), so the test never reads or
 * writes a real warehouse. Skipped when no database answers.
 *
 *  - Each summary line of the client's bills is revenue on the bill job: approved lines are billed
 *    too, a draft line counts as revenue marked "Not approved yet" and changes with the bill.
 *  - Billed memo rows of the client sit on the bill job, never as profit.
 *  - A work order another job earns from with its own price is left out of the bill job's revenue,
 *    and its billed memo goes to that job.
 *  - Warehouse extra services of the client sit on the bill job with no revenue of their own.
 *  - Closed months are skipped and counted; a canceled bill leaves open months; running again
 *    changes nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { runSync } from './sync';
import { addJobLink, closePeriod, createClient, createJob, getJob, updateJob } from './test-exports';

const ready = await databaseReady();

const WAREHOUSE = 'wh-bill';
const WO_KIT = '22222222-2222-4222-8222-0000000000b1';
const WO_LOOSE = '22222222-2222-4222-8222-0000000000b2';
const REPORT_OCT = 'report-oct';
const REPORT_NOV = 'report-nov';
const REPORT_MAR = 'report-mar';
const TYPE_PROJECT = 'type-bill-project';

describe.skipIf(!ready)('a job that earns from the warehouse bill', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let schema: string;
  let customerId: string;
  let clientId: string;
  let billJobId: string;
  let kitJobId: string;
  const q = (text: string, values?: unknown[]) => org.query(text.replaceAll('$S', `"${schema}"`), values);

  interface Row {
    ref: string;
    kind: string;
    job_id: string | null;
    amount_cents: string;
    approved: boolean;
    note: string | null;
  }
  const billRows = () =>
    org.query<Row>(
      `select source_ref as ref, kind, job_id, amount_cents::text as amount_cents, approved, note from pulse.revenue_entries
        where org_id = $1 and source = 'wms' and deleted_at is null order by source_ref`,
      [org.orgId],
    );
  const sync = async () => {
    const [result] = await runSync(owner, 'wms');
    return result!;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-wmsbill');
    owner = await org.member('owner', 'Bill Owner');
    schema = `wms_${org.orgId.replace(/-/g, '')}`;
    customerId = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'BILL', 'Bill Client')`,
      [customerId, org.orgId],
    );
    await q(`create schema $S`);
    await q(`create table $S.shipment_orders (id text primary key)`);
    await q(`create table $S.warehouses (id text primary key, timezone text)`);
    await q(`create table $S.clients (id text primary key, name text)`);
    await q(
      `create table $S.products (id text primary key, sku text, name text, purchase_price double precision)`,
    );
    await q(
      `create table $S.purchase_order_lines (id text primary key, product_id text, unit_cost double precision, received_quantity integer, updated_at text)`,
    );
    await q(
      `create table $S.work_orders (id text primary key, code text, status text, type text, extra_note text, client_id text, warehouse_id text, kit_product_id text,
         requested_qty integer, processed_qty integer, planned_finish_at text, actual_start_at text, actual_finish_at text)`,
    );
    await q(
      `create table $S.work_order_components (id text primary key, work_order_id text, component_product_id text, component_qty integer, total_qty integer, consumed_qty integer)`,
    );
    await q(`create table $S.lookup_values (id text primary key, type text, name text)`);
    await q(
      `create table $S.vas_operations (id text primary key, client_id text, warehouse_id text, vas_type_id text, operation_at text, calculation_type text, value double precision,
         note text, reference_order_type text, reference_number text)`,
    );
    await q(
      `create table $S.billing_reports (id text primary key, bill_number text, client_id text, period_end text, calc_status text, bill_status text)`,
    );
    await q(
      `create table $S.billing_report_lines (id text primary key, report_id text, operation_type text, adjusted_price double precision, is_detail boolean, reference_number text)`,
    );
    await q(`insert into $S.warehouses values ($1, 'America/Chicago')`, [WAREHOUSE]);
    await q(`insert into $S.clients values ($1, 'Bill Client')`, [customerId]);
    await q(`insert into $S.products values ('kit-b', 'KIT-B', 'Kit', 0)`);
    await q(
      `insert into $S.work_orders values
         ($1, 'WO000601', 'In Process', 'Work Order with Picking', null, $3, $4, 'kit-b', 100, 0, null, null, null),
         ($2, 'WO000602', 'In Process', 'Work Order with Picking', null, $3, $4, 'kit-b', 10, 0, null, null, null)`,
      [WO_KIT, WO_LOOSE, customerId, WAREHOUSE],
    );
    await q(`insert into $S.lookup_values values ($1, 'vas_type', 'Special Project')`, [TYPE_PROJECT]);
    // One extra service with its own total on no work order, one on the kit job's work order.
    await q(
      `insert into $S.vas_operations values
         ('vas-bill', $1, $2, $3, '2026-10-15T18:00:00.000Z', 'Total Price', 40, 'Relabel', null, null),
         ('vas-kit', $1, $2, $3, '2026-10-16T18:00:00.000Z', 'Total Price', 25, 'Kit inserts', 'Work Order', 'WO000601')`,
      [customerId, WAREHOUSE, TYPE_PROJECT],
    );
    // October is approved, November is a draft, March sits in a closed month.
    await q(
      `insert into $S.billing_reports values
         ($1, 'B-10', $4, '2026-10-31', 'Successful', 'Approved'),
         ($2, 'B-11', $4, '2026-11-30', 'Successful', 'Draft'),
         ($3, 'B-03', $4, '2026-03-31', 'Successful', 'Approved')`,
      [REPORT_OCT, REPORT_NOV, REPORT_MAR, customerId],
    );
    await q(
      `insert into $S.billing_report_lines values
         ('l1', $1, 'Storage', 300, false, null),
         ('l2', $1, 'Work Order', 150, false, null),
         ('l3', $1, 'Work Order', 100, true, 'WO000601'),
         ('l4', $1, 'Work Order', 50, true, 'WO000602'),
         ('l5', $1, 'Storage', 300, true, 'Average of 31 daily snapshots'),
         ('l6', $2, 'Storage', 200, false, null),
         ('l7', $3, 'Storage', 80, false, null)`,
      [REPORT_OCT, REPORT_NOV, REPORT_MAR],
    );
    await org.query(
      `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
      [org.orgId, schema],
    );
    clientId = (await createClient(owner, { name: 'Bill Client', coreCustomerId: customerId })).id;
    billJobId = (
      await createJob(owner, {
        name: 'Warehouse services',
        clientId,
        status: 'active',
        kind: 'ongoing',
        revenueSource: 'wms_bill',
        startDate: '2026-01-05',
      })
    ).id;
    const kit = await createJob(owner, {
      name: 'Kit build',
      clientId,
      status: 'active',
      plannedUnits: '100',
      unitPrice: '5.0000',
    });
    kitJobId = kit.id;
    await addJobLink(owner, kitJobId, { targetType: 'wms_work_order', targetId: WO_KIT, title: 'WO000601' });
    await org.query(
      `update pulse.settings set wms_sync_materials = false, wms_contract_prices = false where org_id = $1`,
      [org.orgId],
    );
    await closePeriod(owner, '2026-03');
  }, 120_000);

  afterAll(async () => {
    if (org) {
      await org.query('delete from core.wms_tenants where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
      await org.query('delete from core.customers where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.destroy();
    }
  });

  it('books each bill line as revenue on the bill job, once, and leaves out the work another job earns', async () => {
    const result = await sync();
    expect(result.status).toBe('ok');
    const rows = await billRows();
    expect(
      rows.map(({ ref, kind, job_id, amount_cents, approved }) => ({
        ref,
        kind,
        job_id,
        amount_cents,
        approved,
      })),
    ).toEqual([
      // Billed memo: on the bill job; the work order the kit job earns from goes to the kit job.
      {
        ref: `wms:bill:${REPORT_NOV}:storage`,
        kind: 'invoice',
        job_id: billJobId,
        amount_cents: '20000',
        approved: false,
      },
      {
        ref: `wms:bill:${REPORT_OCT}:storage`,
        kind: 'invoice',
        job_id: billJobId,
        amount_cents: '30000',
        approved: true,
      },
      {
        ref: `wms:bill:${REPORT_OCT}:wo:${WO_KIT}`,
        kind: 'invoice',
        job_id: kitJobId,
        amount_cents: '10000',
        approved: true,
      },
      {
        ref: `wms:bill:${REPORT_OCT}:work-order`,
        kind: 'invoice',
        job_id: billJobId,
        amount_cents: '5000',
        approved: true,
      },
      // Revenue: $150.00 of work orders less the $100.00 the kit job earns with its own price.
      {
        ref: `wms:billrev:${REPORT_NOV}:storage`,
        kind: 'fee',
        job_id: billJobId,
        amount_cents: '20000',
        approved: false,
      },
      {
        ref: `wms:billrev:${REPORT_OCT}:storage`,
        kind: 'fee',
        job_id: billJobId,
        amount_cents: '30000',
        approved: true,
      },
      {
        ref: `wms:billrev:${REPORT_OCT}:work-order`,
        kind: 'fee',
        job_id: billJobId,
        amount_cents: '5000',
        approved: true,
      },
    ]);
    expect(rows.find((row) => row.ref === `wms:billrev:${REPORT_NOV}:storage`)?.note).toMatch(
      /^Not approved yet/,
    );
    // March is closed: its bill is skipped and counted, never written.
    expect(result.skippedClosed).toBeGreaterThanOrEqual(1);

    const bill = await getJob(owner, billJobId);
    // Draft lines count as revenue; only approved ones are billed. The extra service adds nothing.
    expect(bill.stats.revenueCents).toBe(55000);
    expect(bill.stats.billedCents).toBe(35000);
    const kit = await getJob(owner, kitJobId);
    expect(kit.stats.billedCents).toBe(10000);

    // Extra services: the one on no work order sits on the bill job at no price; the kit's keeps its own.
    const vas = await org.query<{ ref: string; job_id: string | null; amount_cents: string | null }>(
      `select source_ref as ref, job_id, amount_cents::text as amount_cents from pulse.vas_entries where org_id = $1 and deleted_at is null order by source_ref`,
      [org.orgId],
    );
    expect(vas).toEqual([
      { ref: 'wms:vas:vas-bill', job_id: billJobId, amount_cents: '0' },
      { ref: 'wms:vas:vas-kit', job_id: kitJobId, amount_cents: '2500' },
    ]);

    // Running again changes nothing.
    const again = await sync();
    expect(again).toMatchObject({ created: 0, updated: 0 });
    expect(await billRows()).toEqual(rows);
  }, 60_000);

  it('a draft that changes is replaced, and a canceled bill leaves', async () => {
    await q(`update $S.billing_report_lines set adjusted_price = 250 where id = 'l6'`);
    await sync();
    expect(
      (await billRows())
        .filter((row) => row.ref.includes(REPORT_NOV))
        .map((row) => [row.ref, row.amount_cents]),
    ).toEqual([
      [`wms:bill:${REPORT_NOV}:storage`, '25000'],
      [`wms:billrev:${REPORT_NOV}:storage`, '25000'],
    ]);
    await q(`update $S.billing_reports set bill_status = 'Canceled' where id = $1`, [REPORT_NOV]);
    await sync();
    expect((await billRows()).filter((row) => row.ref.includes(REPORT_NOV))).toEqual([]);
    expect((await getJob(owner, billJobId)).stats.revenueCents).toBe(35000);
  }, 60_000);

  it('leaving the bill takes its revenue out and gives the billed rows back to the client', async () => {
    await updateJob(owner, billJobId, { revenueSource: 'pulse' });
    const rows = await billRows();
    expect(rows.filter((row) => row.kind === 'fee')).toEqual([]);
    expect(
      rows
        .filter((row) => row.ref.startsWith(`wms:bill:${REPORT_OCT}:`) && !row.ref.includes(':wo:'))
        .every((row) => row.job_id === null),
    ).toBe(true);
    expect((await getJob(owner, billJobId)).stats.revenueCents).toBe(0);
    // The next sync writes the full bill as client memo rows, and the work order split goes.
    await sync();
    expect(
      (await billRows()).map(({ ref, kind, job_id, amount_cents }) => ({ ref, kind, job_id, amount_cents })),
    ).toEqual([
      { ref: `wms:bill:${REPORT_OCT}:storage`, kind: 'invoice', job_id: null, amount_cents: '30000' },
      { ref: `wms:bill:${REPORT_OCT}:work-order`, kind: 'invoice', job_id: null, amount_cents: '15000' },
    ]);
  }, 60_000);
});
