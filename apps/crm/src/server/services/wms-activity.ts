/**
 * Warehouse activity on a CRM deal or account (fix list F-65): the linked WMS client's recent
 * outbound orders and their carrier labels, read only.
 *
 * deal -> its account (`values.account.itemIds[0]`) -> crm.customer_links -> core.customers,
 * whose id IS the WMS `clients.id` (write-through sync, see wms-link.ts). The orders come from
 * the caller org's OWN warehouse schema (core.wms_tenants), never another org's, in one query
 * over indexed columns (`shipment_orders.client_id`, `shipments.order_id`). Never writes to WMS
 * tables.
 *
 * Fails soft: an item that is not a deal or account, an org without the WMS entitlement or
 * warehouse, an account that is not linked, or a WMS read error all answer an empty result with
 * a reason, never an error.
 *
 * Money: the CRM has no money visibility rule of its own (deal values show to everyone who can
 * read the item), so label cost is shown to everyone who can read the record.
 */
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { customerLinks, customers as coreCustomers } from '@kitstak/db/schema';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { items } from '@/server/db/schema';
import { orgModuleFlags } from '@/server/entitlements';
import { logger } from '@/server/logger';
import { requireItem } from './access';
import type { ServiceContext } from './context';
import type {
  CoreCustomerDto,
  WmsActivityDto,
  WmsActivityReason,
  WmsOrderActivityDto,
  WmsShipmentDto,
  WmsTrackingDto,
} from './wms-link-contracts';

/** Orders with an event in this many days... */
export const WMS_ACTIVITY_DAYS = 30;
/** ...and at most this many of them. */
export const WMS_ACTIVITY_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The WMS origin, as the app switcher has it (`(app)/[orgSlug]/layout.tsx`). */
export function wmsBase(): string {
  return (process.env.NEXT_PUBLIC_WMS_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

/** The order's page in the WMS (`apps/wms/src/app/(app)/orders/[id]`). */
export function wmsOrderUrl(orderId: string): string {
  return `${wmsBase()}/orders/${encodeURIComponent(orderId)}`;
}

/**
 * Public tracking pages per carrier code. Same table and rule as the WMS Track action
 * (apps/wms/src/lib/grid-defs/shipping/shipments.ts `trackingUrl`); keep the two in step.
 */
const TRACKING_URL_PATTERNS: Readonly<Record<string, string>> = {
  UPS: 'https://www.ups.com/track?loc=en_US&tracknum={tracking}',
  USPS: 'https://tools.usps.com/go/TrackConfirmAction?tLabels={tracking}',
  FEDEX: 'https://www.fedex.com/fedextrack/?trknbr={tracking}',
  DHL: 'https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id={tracking}',
  ONTRAC: 'https://www.ontrac.com/tracking/?number={tracking}',
};

export function trackingUrl(
  carrier: string | null | undefined,
  trackingNumber: string | null | undefined,
): string | null {
  if (!carrier || !trackingNumber) return null;
  const pattern = TRACKING_URL_PATTERNS[carrier.toUpperCase().replace(/[^A-Z]/g, '')];
  return pattern ? pattern.replace('{tracking}', encodeURIComponent(trackingNumber)) : null;
}

function empty(reason: WmsActivityReason, client: CoreCustomerDto | null = null): WmsActivityDto {
  return {
    available: false,
    reason,
    client,
    orders: [],
    days: WMS_ACTIVITY_DAYS,
    limit: WMS_ACTIVITY_LIMIT,
    truncated: false,
  };
}

/** The account a deal points at (`values.account.itemIds[0]`), when it is a uuid. */
function dealAccountId(values: unknown): string | null {
  if (!values || typeof values !== 'object') return null;
  const account = (values as Record<string, unknown>).account;
  if (!account || typeof account !== 'object') return null;
  const ids = (account as { itemIds?: unknown }).itemIds;
  const first = Array.isArray(ids) ? ids[0] : null;
  return typeof first === 'string' && UUID.test(first) ? first : null;
}

/** The live core customer linked to a live account item of the caller's org. */
async function linkedCustomer(ctx: ServiceContext, accountItemId: string): Promise<CoreCustomerDto | null> {
  const [row] = await ctx.db
    .select({
      id: coreCustomers.id,
      code: coreCustomers.code,
      name: coreCustomers.name,
      status: coreCustomers.status,
    })
    .from(customerLinks)
    .innerJoin(coreCustomers, eq(coreCustomers.id, customerLinks.coreCustomerId))
    .innerJoin(items, eq(items.id, customerLinks.itemId))
    .where(
      and(
        eq(customerLinks.itemId, accountItemId),
        eq(customerLinks.orgId, ctx.orgId),
        eq(coreCustomers.orgId, ctx.orgId),
        isNull(coreCustomers.deletedAt),
        eq(items.orgId, ctx.orgId),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(asc(coreCustomers.name))
    .limit(1);
  return row ?? null;
}

/** One order as the SQL returns it (exported for the unit tests). */
export interface WmsOrderRow {
  readonly id: string;
  readonly code: string;
  readonly channel: string | null;
  readonly store_name: string | null;
  readonly store_order_number: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly shipped_at: string | null;
  readonly delivered_at: string | null;
  readonly cancelled_at: string | null;
  readonly at: string;
  readonly carrier: string | null;
  readonly shipping_service: string | null;
  readonly tracking_number: string | null;
  readonly tracking_numbers: unknown;
  readonly shipments: unknown;
}

interface ShipmentJson {
  readonly id: string;
  readonly carrier: string;
  readonly service: string | null;
  readonly tracking: string;
  readonly cost: number | string | null;
  readonly currency: string | null;
  readonly labelAt: string;
  readonly shippedAt: string | null;
  readonly deliveredAt: string | null;
}

function jsonArray(value: unknown): unknown[] {
  if (typeof value === 'string') {
    try {
      return jsonArray(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value : [];
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/** Pure: an order row to its DTO (tracking deduped, label cost summed over active labels). */
export function toOrderActivity(row: WmsOrderRow): WmsOrderActivityDto {
  const shipments: WmsShipmentDto[] = jsonArray(row.shipments).flatMap((raw) => {
    const s = raw as ShipmentJson;
    const number = text(s?.tracking);
    if (!s || typeof s.id !== 'string' || !number) return [];
    const cost = Number(s.cost ?? 0);
    return [
      {
        id: s.id,
        carrier: s.carrier,
        service: text(s.service),
        tracking: { number, url: trackingUrl(s.carrier, number) },
        labelCost: Number.isFinite(cost) ? Math.round(cost * 100) / 100 : 0,
        currency: text(s.currency) ?? 'USD',
        labelCreatedAt: s.labelAt,
        shippedAt: text(s.shippedAt),
        deliveredAt: text(s.deliveredAt),
      },
    ];
  });

  const carrier = text(row.carrier) ?? shipments[0]?.carrier ?? null;
  const seen = new Set<string>();
  const tracking: WmsTrackingDto[] = [];
  const addTracking = (entry: WmsTrackingDto) => {
    if (seen.has(entry.number)) return;
    seen.add(entry.number);
    tracking.push(entry);
  };
  for (const shipment of shipments) addTracking(shipment.tracking);
  // Orders shipped outside a KitStak label (imported as shipped) carry their numbers on the order.
  if (shipments.length === 0) {
    for (const raw of [row.tracking_number, ...jsonArray(row.tracking_numbers)]) {
      const number = text(raw);
      if (number) addTracking({ number, url: trackingUrl(carrier, number) });
    }
  }

  const labelCost =
    shipments.length > 0 ? Math.round(shipments.reduce((sum, s) => sum + s.labelCost, 0) * 100) / 100 : null;
  return {
    id: row.id,
    code: row.code,
    url: wmsOrderUrl(row.id),
    channel: text(row.channel),
    storeName: text(row.store_name),
    storeOrderNumber: text(row.store_order_number),
    status: row.status,
    createdAt: row.created_at,
    shippedAt: text(row.shipped_at),
    deliveredAt: text(row.delivered_at),
    cancelledAt: text(row.cancelled_at),
    at: row.at,
    carrier,
    service: text(row.shipping_service) ?? shipments[0]?.service ?? null,
    tracking,
    labelCost,
    currency: shipments[0]?.currency ?? 'USD',
    shipments,
  };
}

/** True when the org's warehouse schema holds both tables this reader needs. */
async function warehouseTablesExist(ctx: ServiceContext, schema: string): Promise<boolean> {
  const orders = `"${schema}".shipment_orders`;
  const labels = `"${schema}".shipments`;
  const result = await ctx.db.execute<{ ok: boolean }>(
    sql`select (to_regclass(${orders}) is not null and to_regclass(${labels}) is not null) as ok`,
  );
  return result.rows[0]?.ok === true;
}

/**
 * Recent orders of one WMS client, newest event first, with their active labels: one query.
 * Timestamps are ISO-8601 text in the WMS, so text comparison orders them.
 */
async function readOrders(
  ctx: ServiceContext,
  schema: string,
  clientId: string,
  since: string,
): Promise<WmsOrderRow[]> {
  const orders = wmsTable(schema, 'shipment_orders');
  const labels = wmsTable(schema, 'shipments');
  const result = await ctx.db.execute<WmsOrderRow & Record<string, unknown>>(sql`
    select o.id, o.code, o.channel, o.store_name, o.store_order_number, o.status, o.created_at,
           o.shipped_at, o.delivered_at, o.cancelled_at, o.at, o.carrier, o.shipping_service,
           o.tracking_number, o.tracking_numbers,
           coalesce((
             select json_agg(json_build_object(
                      'id', s.id, 'carrier', s.carrier_code, 'service', s.service_name,
                      'tracking', s.tracking_number, 'cost', s.shipping_cost, 'currency', s.currency,
                      'labelAt', s.label_created_at, 'shippedAt', s.actual_shipment_at,
                      'deliveredAt', s.delivered_at)
                    order by s.package_seq, s.label_created_at)
               from ${labels} s
              where s.order_id = o.id and s.label_status <> 'Voided'
           ), '[]'::json) as shipments
      from (
        select so.*, greatest(so.created_at, coalesce(so.shipped_at, ''), coalesce(so.delivered_at, ''),
                              coalesce(so.cancelled_at, '')) as at
          from ${orders} so
         where so.client_id = ${clientId} and so.deleted_at is null
      ) o
     where o.at >= ${since}
     order by o.at desc, o.code desc
     limit ${WMS_ACTIVITY_LIMIT + 1}`);
  return result.rows;
}

/** Warehouse orders and shipments for a deal or account the caller can read. */
export async function getItemWmsActivity(ctx: ServiceContext, itemId: string): Promise<WmsActivityDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if ((board.kind !== 'deals' && board.kind !== 'accounts') || item.parentItemId !== null)
    return empty('not_applicable');
  if (!(await orgModuleFlags(ctx.orgId)).wms) return empty('not_licensed');

  const accountItemId = board.kind === 'accounts' ? item.id : dealAccountId(item.values);
  const client = accountItemId ? await linkedCustomer(ctx, accountItemId) : null;
  if (!client) return empty('not_linked');

  try {
    const schema = await findWmsTenantSchema(ctx.db, ctx.orgId);
    if (!schema || !(await warehouseTablesExist(ctx, schema))) return empty('not_installed', client);
    const since = new Date(Date.now() - WMS_ACTIVITY_DAYS * 86_400_000).toISOString();
    const rows = await readOrders(ctx, schema, client.id, since);
    return {
      available: true,
      reason: null,
      client,
      orders: rows.slice(0, WMS_ACTIVITY_LIMIT).map(toOrderActivity),
      days: WMS_ACTIVITY_DAYS,
      limit: WMS_ACTIVITY_LIMIT,
      truncated: rows.length > WMS_ACTIVITY_LIMIT,
    };
  } catch (error: unknown) {
    // A warehouse on an older schema must not break the record page.
    logger.warn('crm.wms_activity_failed', {
      itemId,
      error: error instanceof Error ? error.message : String(error),
    });
    return empty('not_installed', client);
  }
}
