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
 * Fails soft: an item that is not a deal or account, an org whose WMS is locked or that has no
 * warehouse, an account that is not linked (or, for a deal, one the caller cannot read), or a
 * WMS read error all answer an empty result with a reason, never an error. A view only WMS still
 * shows the orders: they are a read (CR-4, F-127).
 *
 * Label cost follows the WMS, not the CRM: it is the carrier rate of active shipping labels
 * (`label_type` 'Shipping Label', `label_status` 'Active'), only when the warehouse pays for the
 * shipping (`shipping_charges_billing_type` blank, Sender or Prepaid), the same rule as Pulse
 * (never `shipping_cost`, the client's marked up price, nor `other_cost`). It is sent only to a
 * caller the org's WMS would show carrier cost to (`canSeeCarrierCost`); for everyone else the
 * cost keys are left out of the response and the rate is never read.
 */
import { decimalToCents, centsToNumber } from '@kitstak/programs-engine/money';
import { handoffOrigin } from './handoff-origin';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { customerLinks, customers as coreCustomers } from '@kitstak/db/schema';
import { assertWmsSchemaName, findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import { items } from '@/server/db/schema';
import { orgSiblingLevel } from '@/server/entitlements';
import { NotFoundError } from '@/server/http/errors';
import { logger } from '@/server/logger';
import { requireItem } from './access';
import type { ServiceContext } from './context';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';
import type {
  CoreCustomerDto,
  WmsActivityDto,
  WmsActivityReason,
  WmsOrderActivityDto,
  WmsShipmentDto,
  WmsTrackingDto,
} from './wms-link-contracts';

import { accountActivity } from './account-activity';
/** Orders with an event in this many days... */
export const WMS_ACTIVITY_DAYS = 30;
/** ...and at most this many of them. */
export const WMS_ACTIVITY_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The WMS origin, as the app switcher has it (`(app)/[orgSlug]/layout.tsx`). */
export function wmsBase(): string {
  return handoffOrigin(
    'wms',
    resolveAppOrigin('wms', process.env.NEXT_PUBLIC_WMS_URL, buildAppOriginOptions()),
  );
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
export async function linkedCustomer(
  ctx: ServiceContext,
  accountItemId: string,
): Promise<CoreCustomerDto | null> {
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
  readonly version: number;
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
  /** The warehouse pays for the shipping (billing blank, Sender or Prepaid); null when cost is not read. */
  readonly warehouse_pays?: boolean | null;
}

interface ShipmentJson {
  readonly id: string;
  readonly carrier: string;
  readonly service: string | null;
  readonly tracking: string;
  /** Carrier rate (`shipments.rate`); only present when the caller may see carrier cost. */
  readonly cost?: number | string | null;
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

function carrierCents(value: unknown): bigint | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  try {
    return decimalToCents(value);
  } catch {
    return null;
  }
}

// Preserve the legacy dollar display field only if it can round-trip to the exact cents.
function displayCost(value: bigint | null): number | null {
  if (value === null) return null;
  try {
    const dollars = centsToNumber(value) / 100;
    return decimalToCents(dollars) === value ? dollars : null;
  } catch {
    return null;
  }
}

/**
 * Pure: an order row to its DTO (tracking deduped). With `includeCost`, label cost is the
 * carrier rate summed in cents over the active shipping labels when the warehouse pays, else
 * null; without it the `labelCost` keys are left out entirely (not nulled).
 */
export function toOrderActivity(
  row: WmsOrderRow,
  { includeCost = false }: { readonly includeCost?: boolean } = {},
): WmsOrderActivityDto {
  const warehousePays = includeCost && row.warehouse_pays === true;
  let total: bigint | null = BigInt(0);
  const shipments: WmsShipmentDto[] = jsonArray(row.shipments).flatMap((raw) => {
    const s = raw as ShipmentJson;
    const number = text(s?.tracking);
    if (!s || typeof s.id !== 'string' || !number) return [];
    const shipment: WmsShipmentDto = {
      id: s.id,
      carrier: s.carrier,
      service: text(s.service),
      tracking: { number, url: trackingUrl(s.carrier, number) },
      currency: text(s.currency) ?? 'USD',
      labelCreatedAt: s.labelAt,
      shippedAt: text(s.shippedAt),
      deliveredAt: text(s.deliveredAt),
    };
    if (!includeCost) return [shipment];
    const rate = warehousePays ? carrierCents(s.cost) : null;
    total = total === null || rate === null ? null : total + rate;
    return [{ ...shipment, labelCost: displayCost(rate) }];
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

  const cost = includeCost
    ? {
        labelCost:
          warehousePays &&
          shipments.length > 0 &&
          shipments.every((s) => s.currency === shipments[0]?.currency)
            ? displayCost(total)
            : null,
      }
    : {};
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
    ...cost,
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

/** The WMS carrier cost restriction (apps/wms/src/lib/enums.ts `ROLE_RESTRICTIONS`). */
export const CARRIER_COST_RESTRICTION = 'carrier_cost';
/** The WMS permission to open shipment orders, where carrier cost shows (permission-catalog-data.ts). */
export const SHIPMENT_ORDERS_VIEW = 'fulfillment.shipment_orders.view';

const WMS_IDENTITY_TABLES = [
  'user_profiles',
  'users',
  'user_roles',
  'roles',
  'role_permissions',
  'user_clients',
];

/**
 * Whether the caller may see carrier cost for this client in the org's own WMS, mirrored from
 * the WMS (apps/wms/src/server/auth/{session-store,permissions,scope}.ts). Conservative: false
 * unless ALL of
 *  - the caller has a WMS identity in this warehouse (`user_profiles` row; `users` row, when
 *    there is one, active). A CRM-only user, whatever their CRM role, sees no cost;
 *  - an explicit grant to open shipment orders: WMS legacy role `admin`, or an assigned role
 *    holding `fulfillment.shipment_orders.view`. The WMS pre-seed fallback (a profile with no
 *    role rows yet) is NOT treated as a grant here;
 *  - none of the caller's assigned roles carries the `carrier_cost` restriction (the WMS hides
 *    cost for the union of the roles' restrictions, e.g. the Client role);
 *  - the client is in the caller's WMS client scope (`all_clients`, or a `user_clients` row).
 * A warehouse missing any of these tables, or a failed read, answers false.
 */
export async function canSeeCarrierCost(
  ctx: ServiceContext,
  schema: string,
  clientId: string,
): Promise<boolean> {
  if (!ctx.userId) return false;
  try {
    const present = await ctx.db.execute<{ ok: boolean }>(
      sql`select (${sql.join(
        WMS_IDENTITY_TABLES.map(
          (table) => sql`to_regclass(${`"${assertWmsSchemaName(schema)}".${table}`}) is not null`,
        ),
        sql` and `,
      )}) as ok`,
    );
    if (present.rows[0]?.ok !== true) return false;

    const profiles = wmsTable(schema, 'user_profiles');
    const users = wmsTable(schema, 'users');
    const userRoles = wmsTable(schema, 'user_roles');
    const roles = wmsTable(schema, 'roles');
    const rolePermissions = wmsTable(schema, 'role_permissions');
    const userClients = wmsTable(schema, 'user_clients');
    const userId = ctx.userId;
    const result = await ctx.db.execute<{ allowed: boolean }>(sql`
      select (
        p.user_id is not null
        and not exists (select 1 from ${users} u where u.id::text = ${userId} and u.is_active = false)
        and (
          p.legacy_role = 'admin'
          or exists (select 1 from ${userRoles} ur join ${rolePermissions} rp on rp.role_id = ur.role_id
                      where ur.user_id::text = ${userId} and rp.permission = ${SHIPMENT_ORDERS_VIEW})
        )
        and not exists (select 1 from ${userRoles} ur join ${roles} r on r.id = ur.role_id
                         where ur.user_id::text = ${userId}
                           and coalesce(r.restrictions::jsonb, '[]'::jsonb) @> ${JSON.stringify([CARRIER_COST_RESTRICTION])}::jsonb)
        and (
          p.all_clients
          or exists (select 1 from ${userClients} uc
                      where uc.user_id::text = ${userId} and uc.client_id::text = ${clientId})
        )
      ) is true as allowed
        from (select 1) one
        left join ${profiles} p on p.user_id::text = ${userId}`);
    return result.rows[0]?.allowed === true;
  } catch (error: unknown) {
    logger.warn('crm.wms_activity_cost_check_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** Who pays for shipping (`shipping_charges_billing_type`): left blank means the sender (Pulse rule). */
const WAREHOUSE_PAYS = sql`(o.shipping_charges_billing_type is null or btrim(o.shipping_charges_billing_type) = ''
  or o.shipping_charges_billing_type in ('Sender', 'Prepaid'))`;

/**
 * Recent orders of one WMS client, newest event first, with their active shipping labels: one
 * query. Timestamps are ISO-8601 text in the WMS, so text comparison orders them. The carrier
 * rate and who pays are read only with `includeCost`.
 */
async function readOrders(
  ctx: ServiceContext,
  schema: string,
  clientId: string,
  since: string,
  includeCost: boolean,
): Promise<WmsOrderRow[]> {
  const orders = wmsTable(schema, 'shipment_orders');
  const labels = wmsTable(schema, 'shipments');
  const costField = includeCost ? sql`'cost', s.rate::text,` : sql``;
  const warehousePays = includeCost ? WAREHOUSE_PAYS : sql`null::boolean`;
  const result = await ctx.db.execute<WmsOrderRow & Record<string, unknown>>(sql`
    select o.id, o.version, o.code, o.channel, o.store_name, o.store_order_number, o.status, o.created_at,
           o.shipped_at, o.delivered_at, o.cancelled_at, o.at, o.carrier, o.shipping_service,
           o.tracking_number, o.tracking_numbers, ${warehousePays} as warehouse_pays,
           coalesce((
             select json_agg(json_build_object(
                      'id', s.id, 'carrier', s.carrier_code, 'service', s.service_name,
                      'tracking', s.tracking_number, ${costField} 'currency', s.currency,
                      'labelAt', s.label_created_at, 'shippedAt', s.actual_shipment_at,
                      'deliveredAt', s.delivered_at)
                    order by s.package_seq, s.label_created_at)
               from ${labels} s
              where s.order_id = o.id and s.label_type = 'Shipping Label' and s.label_status = 'Active'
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

/** Whether the caller can read an item (same rule as `requireItem`), without throwing for a miss. */
export async function canReadItem(ctx: ServiceContext, itemId: string): Promise<boolean> {
  try {
    await requireItem(ctx, itemId, 'read');
    return true;
  } catch (error: unknown) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}

/** Warehouse orders and shipments for a deal or account the caller can read. */
export async function getItemWmsActivity(ctx: ServiceContext, itemId: string): Promise<WmsActivityDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if ((board.kind !== 'deals' && board.kind !== 'accounts') || item.parentItemId !== null)
    return empty('not_applicable');
  // Warehouse orders are a read: a view only WMS still shows them (CR-4, F-127).
  if ((await orgSiblingLevel(ctx.orgId, ...integration('crm.wms.activity', 'read'))) === 'off')
    return empty('not_licensed');

  const accountItemId = board.kind === 'accounts' ? item.id : dealAccountId(item.values);
  // A deal shows its account's orders only to a caller who can read that account; otherwise it
  // answers exactly like an unlinked deal, so the account's existence does not leak.
  if (board.kind === 'deals' && accountItemId && !(await canReadItem(ctx, accountItemId)))
    return empty('not_linked');
  const client = accountItemId ? await linkedCustomer(ctx, accountItemId) : null;
  if (!client) return empty('not_linked');

  try {
    const schema = await findWmsTenantSchema(ctx.db, ctx.orgId);
    if (!schema || !(await warehouseTablesExist(ctx, schema))) return empty('not_installed', client);
    const since = new Date(Date.now() - WMS_ACTIVITY_DAYS * 86_400_000).toISOString();
    const includeCost = await canSeeCarrierCost(ctx, schema, client.id);
    const rows = await readOrders(ctx, schema, client.id, since, includeCost);
    const notices = ctx.userId
      ? await accountActivity(ctx.db, ctx.orgId, client.id, 'shipment.confirmed.v1').catch(() => {
          logger.warn('crm.shipment_index_unavailable', { orgId: ctx.orgId });
          return [];
        })
      : [];
    return {
      available: true,
      reason: null,
      client,
      orders: rows.slice(0, WMS_ACTIVITY_LIMIT).map((row) => {
        const order = toOrderActivity(row, { includeCost });
        const match = notices.find((n) => n.id === row.id && n.revision === String(row.version));
        return match &&
          order.shippedAt &&
          !order.cancelledAt &&
          ['Shipped', 'Delivered'].includes(order.status)
          ? { ...order, confirmedAt: match.at }
          : order;
      }),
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
