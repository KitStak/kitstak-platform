/**
 * Shipped orders of a job's warehouse client (SPEC 8.3, fix F-65), through the warehouse sync,
 * against the local database. The throwaway org gets its own tiny warehouse schema
 * (`wms_<org hex>`, only the tables and columns the readers need), so the test never reads or
 * writes a real warehouse. Skipped when no database answers.
 *
 *  - Units shipped per day, in the warehouse time zone, become one production row per job and day
 *    (`wms:shipped:<clientId>:<date>`); a row a person typed for that day is adopted, never doubled.
 *  - A job whose units come from a work order gets no shipped units.
 *  - The carrier charge of live shipping labels the warehouse paid for (billing blank, Sender or
 *    Prepaid) becomes a job cost per day (`wms:label:<clientId>:<date>`). Voided labels, return
 *    labels and shipping the recipient pays for are left out. A voided label takes its cost back out.
 *  - Closed months are skipped and counted; running again changes nothing.
 *  - The job page reads the recent shipments with tracking.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { runSync } from './sync';
import {
  addJobLink,
  closePeriod,
  createClient,
  createJob,
  getJobShipments,
  saveProductionEntry,
} from './test-exports';

const ready = await databaseReady();

const WAREHOUSE = 'wh-ship';
const WO_B = '33333333-3333-4333-8333-0000000000c1';
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!ready)('shipped orders of a warehouse client', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let schema: string;
  let customerA: string;
  let customerB: string;
  let billJobId: string;
  let billJobNumber: string;
  let woJobId: string;
  let typedId: string;
  // D1 and D2 are open days; the closed day sits in a month we close.
  const d1 = daysAgo(3);
  const d2 = daysAgo(2);
  const closedDay = daysAgo(75);
  const q = (text: string, values?: unknown[]) => org.query(text.replaceAll('$S', `"${schema}"`), values);

  const shippedRows = () =>
    org.query<{ id: string; ref: string; job_id: string; units_good: string; source: string }>(
      `select id, source_ref as ref, job_id, units_good::text as units_good, source from pulse.production_entries
        where org_id = $1 and source_ref like 'wms:shipped:%' and deleted_at is null order by source_ref`,
      [org.orgId],
    );
  const labelRows = () =>
    org.query<{ ref: string; job_id: string; amount_cents: string; cost_date: string; category: string }>(
      `select source_ref as ref, job_id, amount_cents::text as amount_cents, cost_date::text as cost_date, category from pulse.cost_entries
        where org_id = $1 and source_ref like 'wms:label:%' and deleted_at is null order by source_ref`,
      [org.orgId],
    );
  const sync = async () => {
    const [result] = await runSync(owner, 'wms');
    return result!;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-wmsship');
    owner = await org.member('owner', 'Ship Owner');
    schema = `wms_${org.orgId.replace(/-/g, '')}`;
    customerA = randomUUID();
    customerB = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $3, 'SHIPA', 'Ship Client'), ($2, $3, 'SHIPB', 'Kit Client')`,
      [customerA, customerB, org.orgId],
    );
    await q(`create schema $S`);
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
    await q(
      `create table $S.shipment_orders (id text primary key, code text, client_id text, warehouse_id text, status text, carrier text, shipping_service text,
         tracking_number text, total_quantity integer, shipping_charges_billing_type text, shipped_at text, is_merged boolean not null default false, deleted_at text)`,
    );
    await q(
      `create table $S.shipments (id text primary key, order_id text, carrier_code text, service_name text, label_type text, label_status text,
         tracking_number text, rate double precision, shipping_cost double precision, other_cost double precision)`,
    );
    await q(`create table $S.shipment_items (id text primary key, shipment_id text, quantity integer)`);
    await q(`insert into $S.warehouses values ($1, 'America/Chicago')`, [WAREHOUSE]);
    await q(`insert into $S.clients values ($1, 'Ship Client'), ($2, 'Kit Client')`, [customerA, customerB]);
    await q(`insert into $S.products values ('kit-c', 'KIT-C', 'Kit', 0)`);
    await q(
      `insert into $S.work_orders values ($1, 'WO000701', 'In Process', 'Work Order with Picking', null, $2, $3, 'kit-c', 10, 0, null, null, null)`,
      [WO_B, customerB, WAREHOUSE],
    );
    // SO-1 shipped at 03:00 UTC, which is still the day before in Chicago.
    await q(
      `insert into $S.shipment_orders (id, code, client_id, warehouse_id, status, carrier, shipping_service, tracking_number, total_quantity, shipping_charges_billing_type, shipped_at, is_merged, deleted_at) values
         ('o1', 'SO-1', $1, $3, 'Shipped', 'UPS', 'Ground', null, 99, 'Sender', $4 || 'T03:00:00.000Z', false, null),
         ('o2', 'SO-2', $1, $3, 'Shipped', 'FedEx', 'Home', 'FX2', 2, 'Recipient', $5 || 'T20:00:00.000Z', false, null),
         ('o3', 'SO-3', $1, $3, 'Delivered', 'USPS', 'Priority', 'US3', 5, null, $4 || 'T18:00:00.000Z', false, null),
         ('o4', 'SO-4', $1, $3, 'Partially Shipped', 'UPS', 'Ground', null, 1, 'Prepaid', $4 || 'T18:00:00.000Z', false, null),
         ('o5', 'SO-5', $1, $3, 'Shipped', 'UPS', 'Ground', null, 8, 'Sender', $4 || 'T18:00:00.000Z', true, null),
         ('o6', 'SO-6', $1, $3, 'Picking', 'UPS', 'Ground', null, 8, 'Sender', null, false, null),
         ('o7', 'SO-7', $1, $3, 'Shipped', 'UPS', 'Ground', null, 8, 'Sender', $4 || 'T18:00:00.000Z', false, '2026-01-01T00:00:00.000Z'),
         ('o8', 'SO-8', $1, $3, 'Shipped', 'UPS', 'Ground', null, 4, 'Sender', $6 || 'T18:00:00.000Z', false, null),
         ('o9', 'SO-9', $2, $3, 'Shipped', 'UPS', 'Ground', null, 7, null, $5 || 'T18:00:00.000Z', false, null)`,
      [customerA, customerB, WAREHOUSE, d2, d1, closedDay],
    );
    await q(
      `insert into $S.shipments values
         ('s1', 'o1', 'ups', 'UPS Ground', 'Shipping Label', 'Active', '1Z1', 7.25, 9.50, 1),
         ('s1v', 'o1', 'ups', 'UPS Ground', 'Shipping Label', 'Voided', '1Z1V', 9.99, 12, 0),
         ('s1r', 'o1', 'ups', 'UPS Ground', 'Return Label', 'Active', '1Z1R', 5, 6, 0),
         ('s2', 'o2', 'fedex', 'FedEx Home', 'Shipping Label', 'Active', 'FX2', 12, 14, 0),
         ('s4', 'o4', 'ups', 'UPS Ground', 'Shipping Label', 'Active', '1Z4', 3.10, 4, 0),
         ('s5', 'o5', 'ups', 'UPS Ground', 'Shipping Label', 'Active', '1Z5', 50, 60, 0),
         ('s8', 'o8', 'ups', 'UPS Ground', 'Shipping Label', 'Active', '1Z8', 4, 5, 0),
         ('s9', 'o9', 'ups', 'UPS Ground', 'Shipping Label', 'Active', '1Z9', 2, 3, 0)`,
    );
    await q(
      `insert into $S.shipment_items values
         ('i1', 's1', 3), ('i1v', 's1v', 3), ('i1r', 's1r', 3), ('i2', 's2', 2), ('i4', 's4', 1), ('i5', 's5', 8), ('i8', 's8', 4), ('i9', 's9', 7)`,
    );
    await org.query(
      `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
      [org.orgId, schema],
    );
    const clientA = (await createClient(owner, { name: 'Ship Client', coreCustomerId: customerA })).id;
    const clientB = (await createClient(owner, { name: 'Kit Client', coreCustomerId: customerB })).id;
    const bill = await createJob(owner, {
      name: 'Fulfillment',
      clientId: clientA,
      status: 'active',
      kind: 'ongoing',
      revenueSource: 'wms_bill',
      startDate: daysAgo(100),
    });
    billJobId = bill.id;
    billJobNumber = bill.number;
    woJobId = (
      await createJob(owner, {
        name: 'Kit build',
        clientId: clientB,
        status: 'active',
        plannedUnits: '10',
        unitPrice: '5.0000',
      })
    ).id;
    await addJobLink(owner, woJobId, { targetType: 'wms_client', targetId: customerB, title: 'Kit Client' });
    await addJobLink(owner, woJobId, { targetType: 'wms_work_order', targetId: WO_B, title: 'WO000701' });
    // Someone typed the people and hours for D2 before the warehouse said what shipped.
    typedId = (
      await saveProductionEntry(owner, {
        jobId: billJobId,
        workDate: d2,
        unitsGood: '0',
        headcount: '2',
        hours: '4',
      })
    ).entry.id;
    await org.query(
      `update pulse.settings set wms_sync_materials = false, wms_contract_prices = false where org_id = $1`,
      [org.orgId],
    );
    await closePeriod(owner, closedDay.slice(0, 7));
  }, 120_000);

  afterAll(async () => {
    if (org) {
      await org.query('delete from core.wms_tenants where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
      await org.query('delete from core.customers where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.destroy();
    }
  });

  it('books shipped units per day and the label cost the warehouse paid, once', async () => {
    const result = await sync();
    // Units: D1 has SO-1 (3 on its live label, shipped 03:00 UTC on D2) and SO-2 (2). D2 has SO-3
    // (no label, its 5 ordered) and SO-4 (1). Merged, deleted and unshipped orders are left out.
    const units = await shippedRows();
    expect(units.map(({ ref, job_id, units_good, source }) => ({ ref, job_id, units_good, source }))).toEqual(
      [
        { ref: `wms:shipped:${customerA}:${d1}`, job_id: billJobId, units_good: '5.000', source: 'wms' },
        { ref: `wms:shipped:${customerA}:${d2}`, job_id: billJobId, units_good: '6.000', source: 'manual' },
      ],
    );
    // The typed row was adopted, not doubled.
    expect(units.find((row) => row.ref.endsWith(d2))?.id).toBe(typedId);
    // Label cost: SO-1's live label ($7.25, not the voided or return one, not the marked up price).
    // SO-2's shipping the recipient pays is no cost. SO-3 has no label. SO-4 is prepaid ($3.10).
    // The kit job gets its label cost but no units: those come from its work order.
    expect(await labelRows()).toEqual(
      [
        {
          ref: `wms:label:${customerA}:${d1}`,
          job_id: billJobId,
          amount_cents: '725',
          cost_date: d1,
          category: 'freight',
        },
        {
          ref: `wms:label:${customerA}:${d2}`,
          job_id: billJobId,
          amount_cents: '310',
          cost_date: d2,
          category: 'freight',
        },
        {
          ref: `wms:label:${customerB}:${d1}`,
          job_id: woJobId,
          amount_cents: '200',
          cost_date: d1,
          category: 'freight',
        },
      ].sort((a, b) => a.ref.localeCompare(b.ref)),
    );
    // SO-8 shipped in a closed month: skipped and counted, never written.
    expect(result.skippedClosed).toBeGreaterThanOrEqual(2);
    expect((await shippedRows()).some((row) => row.ref.endsWith(closedDay))).toBe(false);

    // Running again changes nothing.
    const again = await sync();
    expect(again).toMatchObject({ created: 0, updated: 0 });
    expect(await shippedRows()).toEqual(units);
  }, 60_000);

  it('a voided label takes its cost back out', async () => {
    await q(`update $S.shipments set label_status = 'Voided' where id = 's4'`);
    await sync();
    const labels = await labelRows();
    expect(labels.map((row) => row.ref)).not.toContain(`wms:label:${customerA}:${d2}`);
    expect(labels.map((row) => row.ref)).toContain(`wms:label:${customerA}:${d1}`);
    // SO-4 still shipped its one unit: the day keeps 6.
    expect((await shippedRows()).find((row) => row.ref.endsWith(d2))?.units_good).toBe('6.000');
  }, 60_000);

  it('shows the recent shipments with tracking on the job page', async () => {
    const shipments = await getJobShipments(owner, billJobNumber);
    expect(shipments.available).toBe(true);
    expect(shipments.linked).toBe(true);
    const byCode = new Map(shipments.rows.map((row) => [row.orderCode, row]));
    expect([...byCode.keys()].sort()).toEqual(['SO-1', 'SO-2', 'SO-3', 'SO-4', 'SO-8']);
    expect(byCode.get('SO-1')).toMatchObject({
      shippedOn: d1,
      trackingNumber: '1Z1',
      units: '3.000',
      labelCents: 725,
      paidByWarehouse: true,
    });
    expect(byCode.get('SO-1')?.url).toMatch(/\/orders\/o1$/);
    expect(byCode.get('SO-2')).toMatchObject({
      trackingNumber: 'FX2',
      labelCents: null,
      paidByWarehouse: false,
    });
    expect(byCode.get('SO-3')).toMatchObject({
      status: 'Delivered',
      trackingNumber: 'US3',
      units: '5.000',
      labelCents: null,
      paidByWarehouse: true,
    });
    // A job with no warehouse client has nothing to show.
    const loose = (await createClient(owner, { name: 'Loose Client' })).id;
    const none = await createJob(owner, {
      name: 'Loose job',
      clientId: loose,
      status: 'active',
      plannedUnits: '1',
      unitPrice: '1.0000',
    });
    expect(await getJobShipments(owner, none.number)).toMatchObject({
      available: false,
      linked: false,
      rows: [],
    });
  }, 60_000);
});
