/**
 * WMS rows for the home page search: shipment orders, work orders, products, kits, clients and
 * pages. Each organization's warehouse is its own schema, so the schema is looked up first and no
 * other organization's tables are ever named.
 *
 * Access follows the WMS's own rules (apps/wms/src/server/auth/permissions.ts and scope.ts):
 *   - no `user_profiles` row, or a switched-off `users` row: nothing;
 *   - legacy role `admin`: every permission and every warehouse;
 *   - roles assigned: the union of their `role_permissions`;
 *   - no roles yet: a short list of view permissions that every default role holds. It is narrower
 *     than the WMS's own fallback (a supervisor would also see Clients there), never wider.
 * Rows are narrowed to the person's warehouses and clients the same way the WMS narrows them.
 *
 * The WMS picks the warehouse from a cookie, not from the link. A person who works in more than
 * one organization may land in the other one's warehouse and get "not found" there.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { pagesFor } from '@/lib/search/pages';
import type { SearchResult } from '@/lib/search/types';
import {
  ROWS_PER_KIND,
  bestFirst,
  keywordsOf,
  label,
  matchesQuery,
  subtitleOf,
  text,
  type SearchContext,
  type SearchSource,
} from '../context';

type Row = Record<string, unknown> & { readonly id: string };

const VIEW_ORDERS = 'fulfillment.shipment_orders.view';
const VIEW_WORK_ORDERS = 'inventory.work_orders.view';
const VIEW_PRODUCTS = 'settings.products.view';
const VIEW_CLIENTS = 'settings.clients.view';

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

interface WmsAccess {
  readonly permissions: ReadonlySet<string>;
  /** WHERE fragment over a `client_id` column expression. Rows without a client stay visible. */
  readonly clients: (column: SQL) => SQL;
  /** WHERE fragment over a `warehouse_id` column expression. */
  readonly warehouses: (column: SQL) => SQL;
}

async function resolveWmsAccess(ctx: SearchContext, schema: string): Promise<WmsAccess | null> {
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

async function orders(
  ctx: SearchContext,
  schema: string,
  access: WmsAccess,
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select o.id, o.code, o.store_order_number, o.tracking_number, o.customer_name, o.status, c.name as client
      from ${wmsTable(schema, 'shipment_orders')} o
      left join ${wmsTable(schema, 'clients')} c on c.id = o.client_id
     where o.deleted_at is null
       and ${access.clients(sql`o.client_id`)}
       and ${access.warehouses(sql`o.warehouse_id`)}
       and ${matchesQuery(ctx.query, [sql`o.code`, sql`o.store_order_number`, sql`o.tracking_number`, sql`o.customer_name`])}
     order by ${bestFirst(ctx.query, sql`o.code`)}, o.created_at desc
     limit ${ROWS_PER_KIND}`);
  return found.rows.map((row) => ({
    id: row.id,
    app: 'wms',
    kind: 'order',
    title: `Order ${text(row.code) ?? ''}`.trim(),
    subtitle: subtitleOf(row.customer_name, row.client, label(row.status)),
    href: `${root}/orders/${encodeURIComponent(text(row.code) ?? row.id)}`,
    ...keywordsOf(row.store_order_number, row.tracking_number),
  }));
}

/**
 * A work order names the kit it builds only to a person who may see products, and only when that
 * product is inside their clients. Otherwise the order is found by its own code alone.
 */
async function workOrders(
  ctx: SearchContext,
  schema: string,
  access: WmsAccess,
  root: string,
): Promise<SearchResult[]> {
  const productVisible = access.permissions.has(VIEW_PRODUCTS)
    ? access.clients(sql`p.client_id`)
    : sql`false`;
  const found = await ctx.db.execute<Row>(sql`
    select w.id, w.code, w.type, w.status, p.sku, p.name as product, c.name as client
      from ${wmsTable(schema, 'work_orders')} w
      left join ${wmsTable(schema, 'products')} p on p.id = w.kit_product_id and ${productVisible}
      left join ${wmsTable(schema, 'clients')} c on c.id = w.client_id
     where ${access.clients(sql`w.client_id`)}
       and ${access.warehouses(sql`w.warehouse_id`)}
       and ${matchesQuery(ctx.query, [sql`w.code`, sql`p.sku`, sql`p.name`])}
     order by ${bestFirst(ctx.query, sql`w.code`)}, w.created_at desc
     limit ${ROWS_PER_KIND}`);
  return found.rows.map((row) => ({
    id: row.id,
    app: 'wms',
    kind: 'work_order',
    title: `Work order ${text(row.code) ?? ''}`.trim(),
    subtitle: subtitleOf(row.product ?? row.sku, row.client, label(row.status)),
    href: `${root}/work-orders/${encodeURIComponent(text(row.code) ?? row.id)}`,
    ...keywordsOf(row.sku, row.product),
  }));
}

async function products(
  ctx: SearchContext,
  schema: string,
  access: WmsAccess,
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select p.id, p.sku, p.name, p.barcode, p.is_kit, p.status, c.name as client
      from ${wmsTable(schema, 'products')} p
      left join ${wmsTable(schema, 'clients')} c on c.id = p.client_id
     where ${access.clients(sql`p.client_id`)}
       and ${matchesQuery(ctx.query, [sql`p.sku`, sql`p.name`, sql`p.barcode`])}
     order by ${bestFirst(ctx.query, sql`p.sku`)}, ${bestFirst(ctx.query, sql`p.name`)}, (p.status = 'active') desc, p.sku
     limit ${ROWS_PER_KIND}`);
  return found.rows.map((row) => ({
    id: row.id,
    app: 'wms',
    kind: row.is_kit === true ? 'kit' : 'product',
    title: text(row.name) ?? text(row.sku) ?? 'Product',
    subtitle: subtitleOf(row.sku, row.client, row.status === 'active' ? null : label(row.status)),
    href: `${root}/products/${encodeURIComponent(row.id)}`,
    ...keywordsOf(row.sku, row.barcode),
  }));
}

async function clients(
  ctx: SearchContext,
  schema: string,
  access: WmsAccess,
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select c.id, c.name, c.code, c.status
      from ${wmsTable(schema, 'clients')} c
     where ${access.clients(sql`c.id`)}
       and ${matchesQuery(ctx.query, [sql`c.name`, sql`c.code`])}
     order by ${bestFirst(ctx.query, sql`c.name`)}, c.name
     limit ${ROWS_PER_KIND}`);
  return found.rows.map((row) => ({
    id: row.id,
    app: 'wms',
    kind: 'customer',
    title: text(row.name) ?? 'Client',
    subtitle: subtitleOf(row.code, row.status === 'active' ? null : label(row.status)),
    href: `${root}/clients/${encodeURIComponent(row.id)}`,
    ...keywordsOf(row.code),
  }));
}

export const searchWms: SearchSource = async (ctx) => {
  const schema = await findWmsTenantSchema(ctx.db, ctx.orgId);
  if (!schema) return [];
  const access = await resolveWmsAccess(ctx, schema);
  if (!access) return [];
  const root = ctx.appUrl.wms;
  const can = (key: string): boolean => access.permissions.has(key);
  const pages = pagesFor('wms', access.permissions, (path) => `${root}${path}`);
  const groups = await Promise.all([
    can(VIEW_ORDERS) ? orders(ctx, schema, access, root) : [],
    can(VIEW_WORK_ORDERS) ? workOrders(ctx, schema, access, root) : [],
    can(VIEW_PRODUCTS) ? products(ctx, schema, access, root) : [],
    can(VIEW_CLIENTS) ? clients(ctx, schema, access, root) : [],
  ]);
  return [...pages, ...groups.flat()];
};
