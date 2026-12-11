/**
 * A person's access in one organization's warehouse, by the WMS's own rules
 * (apps/wms/src/server/auth/permissions.ts, scope.ts and session-store.ts `loadWarehouseAccess`):
 *   - no `user_profiles` row, an API user, or a switched-off `users` row: no access (null);
 *   - legacy role `admin`: every permission and every warehouse;
 *   - roles assigned: the union of their `role_permissions`;
 *   - no roles yet: a short list of view permissions that every default role holds. It is narrower
 *     than the WMS's own fallback (a supervisor would also see Clients there), never wider.
 * Shared by Portal search (search/sources/wms.ts) and the launcher's WMS tile (app-access.ts).
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';
import { wmsTable } from '@kitstak/db/wms-tenants';

/** Who is asking: the handle to read with and the person. A search context is one. */
export interface WmsReader {
  readonly db: KitstakPgExecutor;
  readonly userId: string;
}

export const VIEW_ORDERS = 'fulfillment.shipment_orders.view';
export const VIEW_WORK_ORDERS = 'inventory.work_orders.view';
export const VIEW_PRODUCTS = 'settings.products.view';
export const VIEW_CLIENTS = 'settings.clients.view';

/** What a person with a profile but no roles yet may see: held by every default WMS role. */
const NO_ROLE_PERMISSIONS: readonly string[] = [
  VIEW_ORDERS,
  VIEW_WORK_ORDERS,
  VIEW_PRODUCTS,
  'inventory.return_orders.view',
  'inventory.purchase_orders.view',
  'inventory.total_inventory.view',
  'inventory.inventory_by_location.view',
  'inventory.count_plans.view',
  'fulfillment.job_management.view',
  'reports.kit_inventory.view',
];

/** Every permission the search knows about, for an admin. */
const ALL_PERMISSIONS: readonly string[] = [
  ...NO_ROLE_PERMISSIONS,
  VIEW_CLIENTS,
  'fulfillment.packing_station.view',
];

export interface WmsAccess {
  readonly permissions: ReadonlySet<string>;
  /** WHERE fragment over a `client_id` column expression. Rows without a client stay visible. */
  readonly clients: (column: SQL) => SQL;
  /** WHERE fragment over a `warehouse_id` column expression. */
  readonly warehouses: (column: SQL) => SQL;
}

export async function resolveWmsAccess(ctx: WmsReader, schema: string): Promise<WmsAccess | null> {
  const t = (table: string): SQL => wmsTable(schema, table);
  const [profiles, legacy, granted, linked] = await Promise.all([
    ctx.db.execute<
      { legacy_role: string; all_clients: boolean; is_api_user: boolean } & Record<string, unknown>
    >(sql`
      select legacy_role, all_clients, is_api_user from ${t('user_profiles')} where user_id = ${ctx.userId}::uuid limit 1`),
    ctx.db.execute<{ is_active: boolean } & Record<string, unknown>>(sql`
      select is_active from ${t('users')} where id = ${ctx.userId} limit 1`),
    ctx.db.execute<{ permission: string | null; roles: number } & Record<string, unknown>>(sql`
      select rp.permission, 1 as roles
        from ${t('user_roles')} ur
        left join ${t('role_permissions')} rp on rp.role_id = ur.role_id
       where ur.user_id = ${ctx.userId}`),
    ctx.db.execute<{ n: number } & Record<string, unknown>>(sql`
      select count(*)::int as n from ${t('user_warehouses')} where user_id = ${ctx.userId}`),
  ]);
  const profile = profiles.rows[0];
  if (!profile || profile.is_api_user) return null;
  if (legacy.rows[0] && legacy.rows[0].is_active === false) return null;

  const isAdmin = profile.legacy_role === 'admin';
  const hasRoles = granted.rows.length > 0;
  const permissions = isAdmin
    ? ALL_PERMISSIONS
    : hasRoles
      ? granted.rows.map((row) => row.permission).filter((p): p is string => typeof p === 'string')
      : NO_ROLE_PERMISSIONS;

  const clients = (column: SQL): SQL =>
    profile.all_clients
      ? sql`true`
      : sql`(${column} is null or ${column} in (select uc.client_id from ${t('user_clients')} uc where uc.user_id = ${ctx.userId}))`;
  // A non-admin with warehouse links sees only those; with none, every warehouse (they have a profile).
  const warehouses = (column: SQL): SQL =>
    isAdmin || (linked.rows[0]?.n ?? 0) === 0
      ? sql`true`
      : sql`${column} in (select uw.warehouse_id from ${t('user_warehouses')} uw where uw.user_id = ${ctx.userId})`;

  return { permissions: new Set(permissions), clients, warehouses };
}
