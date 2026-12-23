/**
 * Recent warehouse orders in the client panel (fix list F-67): the client's newest outbound
 * orders with their status, carrier, tracking and label cost, read only, each linking into WMS.
 *
 * Same approach as the CRM record page (apps/crm/src/server/services/wms-activity.ts, PR #134):
 * the request org's OWN warehouse schema, orders with an event in the last 30 days, one query over
 * indexed columns (`shipment_orders.client_id`, `shipments.order_id`), never a write. The caller
 * fails soft: any error leaves the list empty.
 *
 * Label cost follows the WMS: the carrier rate of active shipping labels, only when the warehouse
 * pays for the shipping, and only for a viewer the org's WMS would show carrier cost to
 * (`canSeeCarrierCost`, the CRM rule). For anyone else the rate is never read and the `labelCost`
 * key is left out of the response.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { assertWmsSchemaName, wmsTable } from '@kitstak/db/wms-tenants';
import { db } from '@/server/db';

/** Orders with an event in this many days... */
export const RECENT_ORDER_DAYS = 30;
/** ...and at most this many of them on the card (the full list is one click away in WMS). */
export const RECENT_ORDER_LIMIT = 5;

export interface Customer360Tracking {
  readonly number: string;
  /** The carrier's public tracking page, when the carrier is known. */
  readonly url: string | null;
}

export interface Customer360Order {
  readonly id: string;
  /** SO000006 */
  readonly code: string;
  readonly status: string;
  /** The newest of created, shipped, delivered and cancelled (ISO). */
  readonly at: string;
  readonly carrier: string | null;
  readonly tracking: readonly Customer360Tracking[];
  /**
   * Sum of the active shipping labels' carrier rate when the warehouse pays, else null. Left out
   * entirely when the viewer may not see carrier cost.
   */
  readonly labelCost?: number | null;
  readonly currency: string;
  /** The order's page in WMS. */
  readonly url: string;
}

/**
 * Public tracking pages per carrier code. Same table and rule as the WMS Track action
 * (apps/wms/src/lib/grid-defs/shipping/shipments.ts) and the CRM (wms-activity.ts); keep them in step.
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

/** One order as the SQL returns it (exported for the unit tests). */
export interface RecentOrderRow {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly at: string;
  readonly carrier: string | null;
  readonly tracking_number: string | null;
  readonly tracking_numbers: unknown;
  readonly shipments: unknown;
  /** The warehouse pays for the shipping; null when cost is not read. */
  readonly warehouse_pays?: boolean | null;
}

interface ShipmentJson {
  readonly carrier?: unknown;
  readonly tracking?: unknown;
  readonly cost?: unknown;
  readonly currency?: unknown;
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

const cents = (value: unknown): number => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
};

/**
 * Pure: an order row to the card's shape. Tracking numbers are deduped; an order shipped outside
 * a KitStak label keeps the numbers stored on the order. With `includeCost`, `labelCost` is the
 * carrier rate summed in cents over the labels when the warehouse pays, else null; without it the
 * key is not there at all.
 */
export function toRecentOrder(
  row: RecentOrderRow,
  { includeCost, wmsOrigin }: { readonly includeCost: boolean; readonly wmsOrigin: string },
): Customer360Order {
  const labels = jsonArray(row.shipments).filter(
    (raw): raw is ShipmentJson =>
      Boolean(raw) && typeof raw === 'object' && text((raw as ShipmentJson).tracking) !== null,
  );
  const carrier = text(row.carrier) ?? text(labels[0]?.carrier) ?? null;
  const seen = new Set<string>();
  const tracking: Customer360Tracking[] = [];
  const add = (number: string | null, labelCarrier: string | null) => {
    if (!number || seen.has(number)) return;
    seen.add(number);
    tracking.push({ number, url: trackingUrl(labelCarrier, number) });
  };
  for (const label of labels) add(text(label.tracking), text(label.carrier) ?? carrier);
  if (labels.length === 0)
    for (const raw of [row.tracking_number, ...jsonArray(row.tracking_numbers)]) add(text(raw), carrier);

  const warehousePays = includeCost && row.warehouse_pays === true;
  const cost = includeCost
    ? {
        labelCost:
          warehousePays && labels.length > 0
            ? labels.reduce((sum, label) => sum + cents(label.cost), 0) / 100
            : null,
      }
    : {};
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    at: row.at,
    carrier,
    tracking,
    ...cost,
    currency: text(labels[0]?.currency) ?? 'USD',
    url: `${wmsOrigin}/orders/${encodeURIComponent(row.id)}`,
  };
}

/** The WMS carrier cost restriction (apps/wms/src/lib/enums.ts `ROLE_RESTRICTIONS`). */
export const CARRIER_COST_RESTRICTION = 'carrier_cost';
/** The WMS permission to open shipment orders, where carrier cost shows. */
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
 * Whether the viewer may see carrier cost for this client in the org's own WMS. The same rule as
 * the CRM (apps/crm/src/server/services/wms-activity.ts `canSeeCarrierCost`), mirrored from the
 * WMS; keep the two in step. False unless ALL of: a WMS identity in this warehouse (an active
 * user), an explicit grant to open shipment orders (legacy `admin` or a role holding
 * `fulfillment.shipment_orders.view`), no assigned role with the `carrier_cost` restriction, and
 * the client in the viewer's WMS client scope. A missing table or a failed read answers false.
 */
export async function canSeeCarrierCost(
  schema: string,
  userId: string | null | undefined,
  clientId: string,
): Promise<boolean> {
  if (!userId) return false;
  try {
    const present = await db.execute<{ ok: boolean }>(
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
    const result = await db.execute<{ allowed: boolean }>(sql`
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
  } catch (error) {
    console.warn(
      '[projects] customer 360 carrier cost check failed',
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

/** Who pays for shipping (`shipping_charges_billing_type`): blank means the sender (Pulse rule). */
const WAREHOUSE_PAYS = sql`(o.shipping_charges_billing_type is null or btrim(o.shipping_charges_billing_type) = ''
  or o.shipping_charges_billing_type in ('Sender', 'Prepaid'))`;

/**
 * The client's newest orders (event in the last 30 days), newest first, with their active shipping
 * labels: one query. WMS timestamps are ISO-8601 text, so text comparison orders them. The carrier
 * rate and who pays are read only with `includeCost`. The caller checks the tables exist.
 */
export async function readRecentOrders(
  schema: string,
  clientId: string,
  includeCost: boolean,
  now = new Date(),
  /** Only orders of these warehouses. Left out, every warehouse of the client. */
  warehouses?: readonly string[],
): Promise<RecentOrderRow[]> {
  const orders = wmsTable(schema, 'shipment_orders');
  const labels = wmsTable(schema, 'shipments');
  const since = new Date(now.getTime() - RECENT_ORDER_DAYS * 86_400_000).toISOString();
  const costField = includeCost ? sql`'cost', s.rate,` : sql``;
  const warehousePays = includeCost ? WAREHOUSE_PAYS : sql`null::boolean`;
  const inWarehouses = warehouses
    ? sql`and so.warehouse_id::text = any(${sql.param([...warehouses])}::text[])`
    : sql``;
  const result = await db.execute<RecentOrderRow & Record<string, unknown>>(sql`
    select o.id, o.code, o.status, o.at, o.carrier, o.tracking_number, o.tracking_numbers,
           ${warehousePays} as warehouse_pays,
           coalesce((
             select json_agg(json_build_object('carrier', s.carrier_code, 'tracking', s.tracking_number, ${costField} 'currency', s.currency)
                    order by s.package_seq, s.label_created_at)
               from ${labels} s
              where s.order_id = o.id and s.label_type = 'Shipping Label' and s.label_status = 'Active'
           ), '[]'::json) as shipments
      from (
        select so.*, greatest(so.created_at, coalesce(so.shipped_at, ''), coalesce(so.delivered_at, ''),
                              coalesce(so.cancelled_at, '')) as at
          from ${orders} so
         where so.client_id = ${clientId} and so.deleted_at is null ${inWarehouses}
      ) o
     where o.at >= ${since}
     order by o.at desc, o.code desc
     limit ${RECENT_ORDER_LIMIT}`);
  return result.rows;
}
