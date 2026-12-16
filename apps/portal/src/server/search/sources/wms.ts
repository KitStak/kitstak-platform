/**
 * WMS rows for the home page search: shipment orders, work orders, products, kits, clients and
 * pages. Each organization's warehouse is its own schema, so the schema is looked up first and no
 * other organization's tables are ever named.
 *
 * Access is the WMS's own rule (`@kitstak/db/wms-access`, which the WMS's permissions.ts and scope.ts
 * call too), read by `resolveWmsAccess` (src/server/wms-access.ts):
 *   - no `user_profiles` row, or a switched-off `users` row: nothing; an API user: nothing either;
 *   - legacy role `admin`: every permission and every warehouse;
 *   - roles assigned: the union of their `role_permissions`;
 *   - no roles yet: the default permissions of their legacy role.
 * Rows are narrowed to the person's warehouses and clients the same way the WMS narrows them.
 *
 * The WMS picks the warehouse from a cookie, not from the link. A person who works in more than
 * one organization may land in the other one's warehouse and get "not found" there.
 */
import { NAMES } from '@kitstak/permissions/apps/wms';
import { usesCoreRoles } from '@kitstak/db/member-roles';
import { sourceAccess } from '../permissions';
import 'server-only';
import { sql } from 'drizzle-orm';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { pagesFor } from '@/lib/search/pages';
import {
  VIEW_CLIENTS,
  VIEW_ORDERS,
  VIEW_PRODUCTS,
  VIEW_WORK_ORDERS,
  resolveWmsAccess,
  type WmsAccess,
} from '@/server/wms-access';
import type { SearchResult } from '@/lib/search/types';
import {
  ROWS_PER_KIND,
  bestFirst,
  keywordsOf,
  label,
  matchesRecord,
  subtitleOf,
  text,
  type SearchContext,
  type SearchSource,
} from '../context';

type Row = Record<string, unknown> & { readonly id: string };

// Ledger edits the shared identity. Do not match stale extension names or join across tenants.
const customerJoin = (orgId: string) => sql`left join core.customers master on master.org_id=${orgId}::uuid
  and master.id::text=lower(c.id) and master.deleted_at is null`;
const customerName = sql`coalesce(master.name,c.name)`;

async function orders(
  ctx: SearchContext,
  schema: string,
  access: WmsAccess,
  where: Awaited<ReturnType<typeof sourceAccess>>['where'],
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select o.id, o.code, o.store_order_number, o.tracking_number, o.customer_name, o.status, ${customerName} as client
      from ${wmsTable(schema, 'shipment_orders')} o
      left join ${wmsTable(schema, 'clients')} c on c.id = o.client_id
      ${customerJoin(ctx.orgId)}
     where o.deleted_at is null
       and ${access.clients(sql`o.client_id`)}
       and ${access.warehouses(sql`o.warehouse_id`)}
       and ${where(NAMES[VIEW_ORDERS]!, { warehouse: sql`o.warehouse_id`, client: sql`o.client_id` })}
       and ${matchesRecord(ctx, sql`coalesce(nullif(o.code,''),o.id)`, [sql`o.code`, sql`o.store_order_number`, sql`o.tracking_number`, sql`o.customer_name`])}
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
  where: Awaited<ReturnType<typeof sourceAccess>>['where'],
  root: string,
): Promise<SearchResult[]> {
  const productVisible = access.permissions.has(VIEW_PRODUCTS)
    ? sql`${access.clients(sql`p.client_id`)} and ${where(NAMES[VIEW_PRODUCTS]!, { client: sql`p.client_id` })}`
    : sql`false`;
  const found = await ctx.db.execute<Row>(sql`
    select w.id, w.code, w.type, w.status, p.sku, p.name as product, ${customerName} as client
      from ${wmsTable(schema, 'work_orders')} w
      left join ${wmsTable(schema, 'products')} p on p.id = w.kit_product_id and ${productVisible}
      left join ${wmsTable(schema, 'clients')} c on c.id = w.client_id
      ${customerJoin(ctx.orgId)}
     where ${access.clients(sql`w.client_id`)}
       and ${access.warehouses(sql`w.warehouse_id`)}
       and ${where(NAMES[VIEW_WORK_ORDERS]!, { warehouse: sql`w.warehouse_id`, client: sql`w.client_id` })}
       and ${matchesRecord(ctx, sql`coalesce(nullif(w.code,''),w.id)`, [sql`w.code`, sql`p.sku`, sql`p.name`])}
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
  where: Awaited<ReturnType<typeof sourceAccess>>['where'],
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select p.id, p.sku, p.name, p.barcode, p.is_kit, p.status, ${customerName} as client
      from ${wmsTable(schema, 'products')} p
      left join ${wmsTable(schema, 'clients')} c on c.id = p.client_id
      ${customerJoin(ctx.orgId)}
     where ${access.clients(sql`p.client_id`)} and ${where(NAMES[VIEW_PRODUCTS]!, { client: sql`p.client_id` })}
       and ${matchesRecord(ctx, sql`p.id`, [sql`p.sku`, sql`p.name`, sql`p.barcode`])}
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
  where: Awaited<ReturnType<typeof sourceAccess>>['where'],
  root: string,
): Promise<SearchResult[]> {
  const found = await ctx.db.execute<Row>(sql`
    select c.id, ${customerName} as name, c.code, c.status
      from ${wmsTable(schema, 'clients')} c
      ${customerJoin(ctx.orgId)}
     where ${access.clients(sql`c.id`)} and ${where(NAMES[VIEW_CLIENTS]!, { client: sql`c.id` })}
       and ${matchesRecord(ctx, sql`c.id`, [customerName, sql`c.code`])}
     order by ${bestFirst(ctx.query, customerName)}, ${customerName}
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
  const warehouseIds = usesCoreRoles('wms')
    ? new Set(
        (
          await ctx.db.execute<Row>(sql`select wh.id from ${wmsTable(schema, 'warehouses')} wh
        where ${access.warehouses(sql`wh.id`)}`)
        ).rows.map((row) => row.id),
      )
    : undefined;
  const { active, check, where } = await sourceAccess(
    ctx,
    'wms',
    [
      {
        app: 'wms',
        role: 'warehouse',
        permissions: [...access.permissions].flatMap((key) => NAMES[key] ?? []),
      },
    ],
    warehouseIds,
  );
  const can = (key: string) => check(NAMES[key]);
  const permissions = new Set((active ? Object.keys(NAMES) : [...access.permissions]).filter(can));
  const pages = pagesFor('wms', permissions, (path) => `${root}${path}`);
  const groups = await Promise.all([
    can(VIEW_ORDERS) ? orders(ctx, schema, access, where, root) : [],
    can(VIEW_WORK_ORDERS) ? workOrders(ctx, schema, { ...access, permissions }, where, root) : [],
    can(VIEW_PRODUCTS) ? products(ctx, schema, access, where, root) : [],
    can(VIEW_CLIENTS) ? clients(ctx, schema, access, where, root) : [],
  ]);
  return [...pages, ...groups.flat()];
};
