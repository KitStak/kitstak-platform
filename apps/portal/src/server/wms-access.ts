/**
 * A person's access in one organization's warehouse, decided by the WMS's own rule in
 * `@kitstak/db/wms-access` (the one the WMS's session-store.ts, permissions.ts and scope.ts call):
 * who works in the warehouse, their effective permissions (legacy `admin`: all; roles: their
 * `role_permissions`; no roles: the default set of their legacy role) and the warehouses they see.
 * This file only reads the rows for it, through the org's warehouse schema.
 *
 * Used by Portal search (search/sources/wms.ts) and the launcher's WMS tile (app-access.ts).
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';
import { wmsTable } from '@kitstak/db/wms-tenants';
import { wmsEffectivePermissions, wmsWarehouseAccess, wmsWarehouseReach } from '@kitstak/db/wms-access';

/** Who is asking: the handle to read with and the person. A search context is one. */
export interface WmsReader {
  readonly db: KitstakPgExecutor;
  readonly userId: string;
}

/** The WMS permissions Portal search checks, all keys of the WMS catalog. */
export const VIEW_ORDERS = 'fulfillment.shipment_orders.view';
export const VIEW_WORK_ORDERS = 'inventory.work_orders.view';
export const VIEW_PRODUCTS = 'settings.products.view';
export const VIEW_CLIENTS = 'settings.clients.view';

interface ProfileRow extends Record<string, unknown> {
  readonly legacy_role: string;
  readonly all_clients: boolean;
  readonly is_api_user: boolean;
}

/** The person's `user_profiles` row and the WMS's verdict on it (an inactive `users` row refuses). */
async function readWarehouseAccess(ctx: WmsReader, schema: string) {
  const t = (table: string): SQL => wmsTable(schema, table);
  const [profiles, legacy] = await Promise.all([
    ctx.db.execute<ProfileRow>(sql`
      select legacy_role, all_clients, is_api_user from ${t('user_profiles')} where user_id = ${ctx.userId}::uuid limit 1`),
    ctx.db.execute<{ is_active: boolean } & Record<string, unknown>>(sql`
      select is_active from ${t('users')} where id = ${ctx.userId} limit 1`),
  ]);
  const user = legacy.rows[0];
  return wmsWarehouseAccess(profiles.rows[0], user ? { isActive: user.is_active } : null);
}

/** Whether the WMS opens this warehouse for the person: the WMS's own `loadWarehouseAccess` rule. */
export async function wmsWarehouseOpens(ctx: WmsReader, schema: string): Promise<boolean> {
  return (await readWarehouseAccess(ctx, schema)).ok;
}

export interface WmsAccess {
  readonly permissions: ReadonlySet<string>;
  /** WHERE fragment over a `client_id` column expression. Rows without a client stay visible. */
  readonly clients: (column: SQL) => SQL;
  /** WHERE fragment over a `warehouse_id` column expression. */
  readonly warehouses: (column: SQL) => SQL;
}

/**
 * What Portal search may show from this warehouse, or null for nothing. An API user (a machine
 * login) gets no search results; that is Portal search's own choice, not a WMS rule.
 */
export async function resolveWmsAccess(ctx: WmsReader, schema: string): Promise<WmsAccess | null> {
  const t = (table: string): SQL => wmsTable(schema, table);
  const [access, assigned, granted, linked] = await Promise.all([
    readWarehouseAccess(ctx, schema),
    ctx.db.execute<{ n: number } & Record<string, unknown>>(sql`
      select count(*)::int as n
        from ${t('user_roles')} ur
        join ${t('roles')} r on r.id = ur.role_id
       where ur.user_id = ${ctx.userId}`),
    ctx.db.execute<{ permission: string | null } & Record<string, unknown>>(sql`
      select rp.permission
        from ${t('user_roles')} ur
        join ${t('roles')} r on r.id = ur.role_id
        join ${t('role_permissions')} rp on rp.role_id = r.id
       where ur.user_id = ${ctx.userId}`),
    ctx.db.execute<{ n: number } & Record<string, unknown>>(sql`
      select count(*)::int as n from ${t('user_warehouses')} where user_id = ${ctx.userId}`),
  ]);
  if (!access.ok || access.profile.is_api_user) return null;
  const { profile } = access;

  const permissions = wmsEffectivePermissions({
    legacyRole: profile.legacy_role,
    hasProfile: true,
    roleCount: Number(assigned.rows[0]?.n ?? 0),
    granted: granted.rows.map((row) => row.permission),
  });
  const reach = wmsWarehouseReach({
    legacyRole: profile.legacy_role,
    linkedCount: Number(linked.rows[0]?.n ?? 0),
  });

  const clients = (column: SQL): SQL =>
    profile.all_clients
      ? sql`true`
      : sql`(${column} is null or ${column} in (select uc.client_id from ${t('user_clients')} uc where uc.user_id = ${ctx.userId}))`;
  // A non-admin sees only their linked warehouses; with none, the links match no rows (F-114).
  const warehouses = (column: SQL): SQL =>
    reach === 'all'
      ? sql`true`
      : sql`${column} in (select uw.warehouse_id from ${t('user_warehouses')} uw where uw.user_id = ${ctx.userId})`;

  return { permissions, clients, warehouses };
}
