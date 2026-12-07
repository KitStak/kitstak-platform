/**
 * The shipped order count the WMS order allowance is billed on (wms-shipped-orders.ts). The month
 * helpers are pure. The count runs against the local database with a throwaway organization whose
 * WMS schema holds only the columns the count reads, so it never touches a real warehouse.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';
import {
  countWmsShippedOrders,
  isUtcMonthKey,
  previousUtcMonthKey,
  utcMonthBounds,
  utcMonthKey,
} from './wms-shipped-orders';
import { wmsSchemaNameForOrg } from './wms-tenants';

describe('UTC months (pure)', () => {
  it('names the month of a moment in UTC, not in a local zone', () => {
    expect(utcMonthKey(new Date('2026-11-30T23:59:59.999Z'))).toBe('2026-11');
    expect(utcMonthKey(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12');
    // 7 PM on Nov 30 in New York is already December in UTC.
    expect(utcMonthKey(new Date('2026-11-30T19:00:00-05:00'))).toBe('2026-12');
  });

  it('gives the start of the month and the start of the next one', () => {
    expect(utcMonthBounds('2026-11')).toEqual({ start: new Date('2026-11-01T00:00:00.000Z'), end: new Date('2026-12-01T00:00:00.000Z') });
    expect(utcMonthBounds('2026-12')).toEqual({ start: new Date('2026-12-01T00:00:00.000Z'), end: new Date('2027-01-01T00:00:00.000Z') });
    expect(utcMonthBounds('2028-02').end).toEqual(new Date('2028-03-01T00:00:00.000Z'));
  });

  it('steps back a month across a year', () => {
    expect(previousUtcMonthKey('2026-11')).toBe('2026-10');
    expect(previousUtcMonthKey('2027-01')).toBe('2026-12');
  });

  it('refuses anything that is not YYYY-MM', () => {
    for (const bad of ['2026-13', '2026-1', '2026-00', '26-11', '2026-11-01', '', 'x']) {
      expect(isUtcMonthKey(bad), bad).toBe(false);
      expect(() => utcMonthBounds(bad), bad).toThrow();
    }
    expect(isUtcMonthKey('2026-11')).toBe(true);
  });
});

const ready = await databaseReady(['core.organization', 'core.wms_tenants']);

describe.skipIf(!ready)('countWmsShippedOrders (database)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let schema: string;

  async function addOrder(status: string, shippedAt: string | null, deletedAt: string | null = null): Promise<void> {
    await org.query(`insert into "${schema}"."shipment_orders" (id, status, shipped_at, deleted_at) values (gen_random_uuid()::text, $1, $2, $3)`, [
      status,
      shippedAt,
      deletedAt,
    ]);
  }

  beforeAll(async () => {
    org = await createTestOrg('wms-orders');
    other = await createTestOrg('wms-orders-none');
    schema = wmsSchemaNameForOrg(org.orgId);
    // Only the columns the count reads. A real tenant schema has many more.
    await org.query(`create schema if not exists "${schema}"`);
    await org.query(
      `create table "${schema}"."shipment_orders" (id text primary key, status text not null, shipped_at text, deleted_at text)`,
    );
    await org.query(`insert into core.wms_tenants (org_id, schema_name, status) values ($1, $2, 'active')`, [org.orgId, schema]);

    // November 2026, UTC.
    await addOrder('Shipped', '2026-11-01T00:00:00.000Z'); // the first moment counts
    await addOrder('Shipped', '2026-11-15T12:00:00.000Z');
    await addOrder('Partially Shipped', '2026-11-20T08:00:00.000Z'); // first shipment in November
    await addOrder('Delivered', '2026-11-30T23:59:59.999Z'); // the last moment counts, delivered still counts
    // Not November.
    await addOrder('Shipped', '2026-10-31T23:59:59.999Z');
    await addOrder('Shipped', '2026-12-01T00:00:00.000Z');
    // Not shipped, or gone.
    await addOrder('Ready to Ship', null);
    await addOrder('Cancelled', '2026-11-10T00:00:00.000Z');
    await addOrder('Shipped', '2026-11-10T00:00:00.000Z', '2026-11-11T00:00:00.000Z');
  });

  afterAll(async () => {
    await org?.query(`drop schema if exists "${schema}" cascade`);
    await org?.destroy();
    await other?.destroy();
  });

  it('counts orders first shipped inside the month, both edges included and excluded the right way', async () => {
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11')).resolves.toBe(4);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-10')).resolves.toBe(1);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-12')).resolves.toBe(1);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-09')).resolves.toBe(0);
  });

  it('can start the count later in the month, as at the end of a free trial', async () => {
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11', { from: new Date('2026-11-15T12:00:00.000Z') })).resolves.toBe(3);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11', { from: new Date('2026-11-15T12:00:00.001Z') })).resolves.toBe(2);
    // A date before the month changes nothing. A date at or past its end counts nothing.
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11', { from: new Date('2026-01-01T00:00:00.000Z') })).resolves.toBe(4);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11', { from: new Date('2026-12-01T00:00:00.000Z') })).resolves.toBe(0);
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11', { from: null })).resolves.toBe(4);
  });

  it('is 0 for an organization with no warehouse, and for a warehouse still being set up', async () => {
    await expect(countWmsShippedOrders(org.db, other.orgId, '2026-11')).resolves.toBe(0);
    await expect(countWmsShippedOrders(org.db, 'not-an-org-id', '2026-11')).resolves.toBe(0);
    await org.query(`update core.wms_tenants set status = 'provisioning' where org_id = $1`, [org.orgId]);
    try {
      await expect(countWmsShippedOrders(org.db, org.orgId, '2026-11')).resolves.toBe(0);
    } finally {
      await org.query(`update core.wms_tenants set status = 'active' where org_id = $1`, [org.orgId]);
    }
  });

  it('refuses a bad month instead of counting nothing', async () => {
    await expect(countWmsShippedOrders(org.db, org.orgId, '2026-13')).rejects.toThrow();
  });
});
