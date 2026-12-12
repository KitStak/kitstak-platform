/**
 * `listApprovedWmsBills` against the live database (F-125): the approved bills of one org's
 * warehouse, read only, with the client matched in `core.customers` of the same org only, the
 * reader's own condition (`where`), the month and export filters, both orders and the limit; null
 * while the warehouse has no bill table.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';
import { listApprovedWmsBills } from './wms-bills';

const ready = await databaseReady(['core.organization', 'core.customers', 'wms.billing_reports']);

describe.skipIf(!ready)('listApprovedWmsBills (database)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let schema: string;
  let customerId: string;
  let othersCustomerId: string;
  const ids: Record<string, string> = {};

  const bill = async (
    key: string,
    values: {
      status: string;
      calc?: string;
      end: string;
      total: number;
      exported?: boolean;
      client?: string;
    },
  ) => {
    ids[key] = randomUUID();
    await org.query(
      `insert into "${schema}".billing_reports (id, contract_id, bill_number, calc_status, client_id, warehouse_id, calculated_at,
              period_start, period_end, bill_status, total_price, currency, exported_to_integration, created_at, updated_at, version)
       values ($1, 'contract-1', $2, $3, $4, 'warehouse-1', now()::text, $5, $6, $7, $8, 'USD', $9, now()::text, now()::text, 1)`,
      [
        ids[key],
        `B-${key}`,
        values.calc ?? 'Successful',
        values.client ?? customerId,
        `${values.end.slice(0, 8)}01T00:00:00.000Z`,
        `${values.end}T23:59:59.999Z`,
        values.status,
        values.total,
        values.exported ?? false,
      ],
    );
  };

  beforeAll(async () => {
    org = await createTestOrg('wms-bills');
    other = await createTestOrg('wms-bills-other');
    schema = `wms_${org.orgId.replace(/-/g, '')}`;
    await org.query(`create schema "${schema}"`);
    await org.query(`create table "${schema}".billing_reports (like wms.billing_reports including all)`);
    customerId = randomUUID();
    othersCustomerId = randomUUID();
    await org.query(`insert into core.customers (id, org_id, code, name) values ($1, $2, 'HRBR', 'Harbor')`, [
      customerId,
      org.orgId,
    ]);
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'ELSE', 'Elsewhere')`,
      [othersCustomerId, other.orgId],
    );
    await bill('oct', { status: 'Approved', end: '2026-10-31', total: 10 });
    await bill('nov', { status: 'Approved', end: '2026-11-30', total: 20.5 });
    await bill('novExported', { status: 'Approved', end: '2026-11-30', total: 30, exported: true });
    await bill('othersClient', {
      status: 'Approved',
      end: '2026-09-30',
      total: 40,
      client: othersCustomerId,
    });
    await bill('draft', { status: 'Draft', end: '2026-11-30', total: 50 });
    await bill('canceled', { status: 'Canceled', end: '2026-11-30', total: 60 });
    await bill('failed', { status: 'Approved', calc: 'Failed', end: '2026-11-30', total: 70 });
  });
  afterAll(async () => {
    await org?.query(`drop schema if exists "${schema}" cascade`).catch(() => null);
    await org?.query('delete from core.customers where id in ($1, $2)', [customerId, othersCustomerId]);
    await org?.destroy();
    await other?.destroy();
  });

  const list = (input: Partial<Parameters<typeof listApprovedWmsBills>[1]> = {}) =>
    listApprovedWmsBills(org.db, {
      schemaName: schema,
      orgId: org.orgId,
      order: 'period_end',
      limit: 50,
      ...input,
    });

  it('lists approved, successfully calculated bills oldest first, with the client of this org only', async () => {
    expect(await list()).toEqual([
      {
        id: ids.othersClient,
        billNumber: 'B-othersClient',
        clientName: null,
        periodEnd: '2026-09-30',
        totalCents: '4000',
        exported: false,
      },
      {
        id: ids.oct,
        billNumber: 'B-oct',
        clientName: 'Harbor',
        periodEnd: '2026-10-31',
        totalCents: '1000',
        exported: false,
      },
      {
        id: ids.nov,
        billNumber: 'B-nov',
        clientName: 'Harbor',
        periodEnd: '2026-11-30',
        totalCents: '2050',
        exported: false,
      },
      {
        id: ids.novExported,
        billNumber: 'B-novExported',
        clientName: 'Harbor',
        periodEnd: '2026-11-30',
        totalCents: '3000',
        exported: true,
      },
    ]);
  });

  it('filters by export and month, adds the reader condition, orders for the picker and limits', async () => {
    expect((await list({ withoutExported: true }))!.map((row) => row.id)).toEqual([
      ids.othersClient,
      ids.oct,
      ids.nov,
    ]);
    expect((await list({ periodMonth: '2026-11' }))!.map((row) => row.id)).toEqual([
      ids.nov,
      ids.novExported,
    ]);
    expect(await list({ periodMonth: 'November' })).toEqual([]);
    expect(
      (await list({ where: (billId) => sql`${billId} <> ${ids.oct!}` }))!.map((row) => row.id),
    ).not.toContain(ids.oct);
    expect((await list({ order: 'picker' }))!.map((row) => row.id)).toEqual([
      ids.nov,
      ids.oct,
      ids.othersClient,
      ids.novExported,
    ]);
    expect(await list({ limit: 1 })).toHaveLength(1);
  });

  it('is null without a bill table or for a name that is not a warehouse schema', async () => {
    const empty = `wms_${randomUUID().replace(/-/g, '')}`;
    await org.query(`create schema "${empty}"`);
    try {
      expect(await list({ schemaName: empty })).toBeNull();
    } finally {
      await org.query(`drop schema "${empty}"`);
    }
    expect(await list({ schemaName: 'public' })).toBeNull();
  });
});
