/**
 * The home page search narrows WMS rows to the person's warehouses the way the WMS does
 * (apps/wms/src/server/auth/scope.ts). F-114: a non-admin with no warehouse links sees no
 * warehouse rows; only a legacy admin sees every warehouse.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, test, vi } from 'vitest';
import type { SearchContext } from '../context';

vi.mock('@kitstak/db/wms-tenants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kitstak/db/wms-tenants')>()),
  findWmsTenantSchema: async () => 'wms',
}));

const { searchWms } = await import('./wms');

const dialect = new PgDialect();
const USER_ID = '0a000000-0000-4000-8000-000000000003';

interface Person {
  readonly legacyRole: string;
  readonly warehouseLinks: number;
}

/** A stand in for the search pool: answers the access reads and records every query. */
function fakeDb(person: Person) {
  const queries: string[] = [];
  const execute = vi.fn(async (statement: SQL) => {
    const text = dialect.sqlToQuery(statement).sql;
    queries.push(text);
    if (text.includes('"user_profiles"'))
      return { rows: [{ legacy_role: person.legacyRole, all_clients: true, is_api_user: false }] };
    if (text.includes('from "wms"."users"')) return { rows: [{ is_active: true }] };
    if (text.includes('"user_roles"')) return { rows: [] };
    if (text.includes('count(*)') && text.includes('"user_warehouses"'))
      return { rows: [{ n: person.warehouseLinks }] };
    return { rows: [] };
  });
  return { db: { execute }, queries };
}

function contextFor(db: unknown): SearchContext {
  return {
    db,
    orgId: '0b000000-0000-4000-8000-000000000001',
    orgSlug: 'acme',
    userId: USER_ID,
    orgRoleRaw: 'member',
    query: 'so-1',
    appUrl: { wms: 'https://wms.test' },
  } as unknown as SearchContext;
}

async function orderQueryFor(person: Person): Promise<string> {
  const { db, queries } = fakeDb(person);
  await searchWms(contextFor(db));
  const orders = queries.find((q) => q.includes('"shipment_orders"'));
  if (!orders) throw new Error('the orders query did not run');
  return orders;
}

describe('searchWms warehouse scope (F-114)', () => {
  test('a non-admin with no warehouse links is narrowed to their links, which match nothing', async () => {
    const orders = await orderQueryFor({ legacyRole: 'operator', warehouseLinks: 0 });
    expect(orders).toMatch(/o\.warehouse_id in \(select uw\.warehouse_id from "wms"\."user_warehouses" uw/);
  });

  test('a non-admin with links is narrowed to them', async () => {
    const orders = await orderQueryFor({ legacyRole: 'operator', warehouseLinks: 1 });
    expect(orders).toMatch(/o\.warehouse_id in \(select uw\.warehouse_id from "wms"\."user_warehouses" uw/);
  });

  test('a legacy admin still sees every warehouse', async () => {
    const orders = await orderQueryFor({ legacyRole: 'admin', warehouseLinks: 0 });
    expect(orders).not.toContain('"user_warehouses"');
  });
});
