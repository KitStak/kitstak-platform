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
  /** False for a client user: they see only the clients they are linked to. */
  readonly allClients?: boolean;
  /** What a custom WMS role grants. Without it the person has only the legacy role. */
  readonly granted?: readonly string[];
}

/** A stand in for the search pool: answers the access reads and records every query. */
function fakeDb(person: Person) {
  const queries: string[] = [];
  const execute = vi.fn(async (statement: SQL) => {
    const text = dialect.sqlToQuery(statement).sql;
    queries.push(text);
    if (text.includes('"user_profiles"'))
      return {
        rows: [
          { legacy_role: person.legacyRole, all_clients: person.allClients ?? true, is_api_user: false },
        ],
      };
    if (text.includes('from "wms"."users"')) return { rows: [{ is_active: true }] };
    if (text.includes('"user_roles"')) {
      const granted = person.granted ?? [];
      if (text.includes('count(*)')) return { rows: [{ n: granted.length > 0 ? 1 : 0 }] };
      return { rows: granted.map((permission) => ({ permission })) };
    }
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

// CFG-10, S-6 (CONFIGURATION_MATRIX.md 4.2): the WMS client user (S-3) in Portal search.
describe('S-6: a WMS client user in the home page search', () => {
  const LINKS = /"wms"\."user_clients"/;

  test('orders are narrowed to the clients the person is linked to', async () => {
    expect(await orderQueryFor({ legacyRole: 'viewer', warehouseLinks: 1, allClients: false })).toMatch(
      /o\.client_id in \(select uc\.client_id from "wms"\."user_clients" uc where uc\.user_id = \$\d+\)/,
    );
  });

  // The whole condition on the listed record itself: the product a work order names has its own rule.
  test.each([
    ['shipment_orders', 'o', 'o.client_id'],
    ['work_orders', 'w', 'w.client_id'],
    ['products', 'p', 'p.client_id'],
    ['clients', 'c', 'c.id'],
  ])('%s are narrowed to those clients', async (table, alias, column) => {
    const { db, queries } = fakeDb({
      legacyRole: 'viewer',
      warehouseLinks: 1,
      allClients: false,
      granted: [
        'fulfillment.shipment_orders.view',
        'inventory.work_orders.view',
        'settings.products.view',
        'settings.clients.view',
      ],
    });
    await searchWms(contextFor(db));
    const listing = queries.filter((q) => q.includes(`from "wms"."${table}" ${alias}\n`));
    expect(listing).toHaveLength(1);
    const condition = listing[0]!.split(/\n\s+where /)[1]!;
    expect(condition).toContain(
      `${column} in (select uc.client_id from "wms"."user_clients" uc where uc.user_id = $`,
    );
  });

  test('a person who works for every client is not narrowed', async () => {
    expect(await orderQueryFor({ legacyRole: 'operator', warehouseLinks: 1 })).not.toMatch(LINKS);
  });
});
