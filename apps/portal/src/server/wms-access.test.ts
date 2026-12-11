/**
 * The Portal reads WMS rows and leaves the decision to the WMS's own rule (`@kitstak/db/wms-access`),
 * so the WMS tile and Portal search follow the WMS (F-126). The rows are faked by table; the rule is
 * the real one.
 */
import { describe, expect, test, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  isPermissionKey,
} from '@kitstak/db/wms-permission-catalog';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';

vi.mock('server-only', () => ({}));

const { VIEW_CLIENTS, VIEW_ORDERS, VIEW_PRODUCTS, VIEW_WORK_ORDERS, resolveWmsAccess, wmsWarehouseOpens } =
  await import('./wms-access');

const SCHEMA = 'wms_0123456789abcdef0123456789abcdef';
const USER = '00000000-0000-4000-8000-000000000002';
const dialect = new PgDialect();
const text = (query: SQL): string => dialect.sqlToQuery(query).sql.replace(/\s+/g, ' ');

interface Rows {
  readonly profile?: { legacy_role: string; all_clients: boolean; is_api_user: boolean };
  readonly active?: boolean;
  readonly roles?: number;
  readonly granted?: readonly string[];
  readonly links?: number;
}

/** A handle that answers each of the reads by the table it names. */
function fakeDb(rows: Rows): KitstakPgExecutor {
  const execute = async (query: SQL) => {
    const q = text(query);
    if (q.includes('"user_profiles"')) return { rows: rows.profile ? [rows.profile] : [] };
    if (q.includes('select is_active'))
      return { rows: rows.active === undefined ? [] : [{ is_active: rows.active }] };
    if (q.includes('rp.permission'))
      return { rows: (rows.granted ?? []).map((permission) => ({ permission })) };
    if (q.includes('"user_roles"')) return { rows: [{ n: rows.roles ?? 0 }] };
    if (q.includes('"user_warehouses"')) return { rows: [{ n: rows.links ?? 0 }] };
    throw new Error(`unexpected query: ${q}`);
  };
  return { execute } as unknown as KitstakPgExecutor;
}
const read = (rows: Rows) => resolveWmsAccess({ db: fakeDb(rows), userId: USER }, SCHEMA);
const profile = (legacy_role: string, extra: Partial<NonNullable<Rows['profile']>> = {}) => ({
  legacy_role,
  all_clients: true,
  is_api_user: false,
  ...extra,
});

describe('WMS access read for the Portal', () => {
  test('the keys Portal search checks are WMS catalog keys', () => {
    for (const key of [VIEW_ORDERS, VIEW_WORK_ORDERS, VIEW_PRODUCTS, VIEW_CLIENTS])
      expect(isPermissionKey(key)).toBe(true);
  });

  test('the tile opens with a profile and no switched off users row, as in the WMS', async () => {
    const opens = (rows: Rows) => wmsWarehouseOpens({ db: fakeDb(rows), userId: USER }, SCHEMA);
    expect(await opens({ profile: profile('viewer') })).toBe(true);
    expect(await opens({ profile: profile('viewer'), active: true })).toBe(true);
    expect(await opens({ profile: profile('viewer'), active: false })).toBe(false);
    expect(await opens({})).toBe(false);
  });

  test('no profile or a switched off user: nothing', async () => {
    expect(await read({})).toBeNull();
    expect(await read({ profile: profile('admin'), active: false })).toBeNull();
  });

  test('an API user gets no search results', async () => {
    expect(await read({ profile: profile('admin', { is_api_user: true }) })).toBeNull();
  });

  test('legacy admin: every catalog key', async () => {
    const access = await read({ profile: profile('admin') });
    expect([...(access?.permissions ?? [])].sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  test('no roles yet: the default set of the legacy role, so a supervisor sees Clients', async () => {
    const manager = await read({ profile: profile('manager') });
    expect([...(manager?.permissions ?? [])].sort()).toEqual(
      [...new Set(DEFAULT_ROLE_PERMISSIONS.manager)].sort(),
    );
    expect(manager?.permissions.has(VIEW_CLIENTS)).toBe(true);
    expect((await read({ profile: profile('viewer') }))?.permissions.has(VIEW_CLIENTS)).toBe(false);
  });

  test('roles assigned: their permissions, not the legacy role defaults', async () => {
    const access = await read({ profile: profile('manager'), roles: 1, granted: [VIEW_ORDERS] });
    expect(access?.permissions.has(VIEW_ORDERS)).toBe(true);
    expect(access?.permissions.has(VIEW_CLIENTS)).toBe(false);
  });

  test('warehouses: links narrow a non admin, even with none (F-114); an admin sees all', async () => {
    const column = sql`o.warehouse_id`;
    const where = async (rows: Rows) => text((await read(rows))!.warehouses(column));
    expect(await where({ profile: profile('operator'), links: 2 })).toContain('"user_warehouses"');
    expect(await where({ profile: profile('operator'), links: 0 })).toContain('"user_warehouses"');
    expect(await where({ profile: profile('admin'), links: 2 })).toBe('true');
  });
});
