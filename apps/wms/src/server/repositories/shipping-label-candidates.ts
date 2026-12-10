/**
 * Create label dialog (Carrier Shipment Details and plan detail Orders tab): the orders that can get a
 * shipping label now, with the carrier and service the label would use. Labels are then created through
 * `POST /api/orders/bulk/labels` (`action: "create"`), the same path as Shipment Orders → Label → Create.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { scopeSql } from './shipping-grid';
import { dbAll } from '@/server/db/sql';
import { pickupSqlText } from '@/lib/customer-pickup';

/** Statuses the label domain accepts (`shipping.createLabel`). */
export const LABELABLE_ORDER_STATUSES = [
  'Open',
  'Ready to Pick',
  'Packing Started',
  'Ready to Load',
  'Loading Started',
  'Ready to Ship',
  'Partially Shipped',
] as const;

export interface LabelCandidate {
  readonly id: string;
  readonly code: string;
  readonly status: string;
  readonly warehouseCode: string;
  readonly clientName: string | null;
  readonly customerName: string;
  /** "UPS-TEST - UPS Ground" when the order names a carrier service; null = the label is rate-shopped. */
  readonly carrierService: string | null;
  readonly weightOz: number;
  /** Active shipping labels already on the order (a second label needs a void first). */
  readonly activeLabels: number;
  /** True when the order needs a label but its warehouse has no active carrier connection. */
  readonly noCarrier: boolean;
  /** Why a label can't be created right now, or null. */
  readonly blockedReason: string | null;
}

const raw = (s: string): SQL => sql.raw(s);

export const NO_CARRIER_REASON = 'No carrier is set up for this warehouse';

/** Why an order can't get a label (PURE). */
export function labelBlockReason(
  status: string,
  activeLabels: number,
  customerPickup = false,
  hasCarrier = true,
): string | null {
  if (!(LABELABLE_ORDER_STATUSES as readonly string[]).includes(status))
    return `A label can't be created for a ${status} order`;
  if (customerPickup) return 'Customer pickup orders need no label';
  if (activeLabels > 0) return 'The order already has an active label. Void it first to relabel.';
  if (!hasCarrier) return NO_CARRIER_REASON;
  return null;
}

export async function labelCandidates(
  db: AppDb,
  auth: AuthContext,
  input: { readonly q?: string; readonly planId?: string },
): Promise<readonly LabelCandidate[]> {
  const scope = scopeSql(raw('o.warehouse_id'), raw('o.client_id'), auth.viewScope);
  const q = input.q?.trim();
  const search = q
    ? sql`AND (o.code ILIKE ${`%${q}%`} ESCAPE '' OR o.customer_name ILIKE ${`%${q}%`} ESCAPE '' OR o.store_order_number ILIKE ${`%${q}%`} ESCAPE '')`
    : sql``;
  const plan = input.planId
    ? sql`AND o.id IN (SELECT order_id FROM shipment_plan_orders WHERE plan_id = ${input.planId})`
    : sql``;
  // Without a plan, list only orders that could take a label; on a plan, list every order so the dialog explains the rest.
  const statusFilter = input.planId
    ? sql``
    : sql`AND o.status IN (${sql.join(
        LABELABLE_ORDER_STATUSES.map((s) => sql`${s}`),
        sql`, `,
      )})`;
  const rows = await dbAll<
    Omit<LabelCandidate, 'blockedReason' | 'noCarrier'> & {
      readonly customerPickup: boolean;
      readonly hasCarrier: boolean;
    }
  >(
    db,
    sql`
    SELECT o.id AS id, o.code AS code, o.status AS status, w.code AS "warehouseCode", c.name AS "clientName", o.customer_name AS "customerName",
      CASE WHEN cs.id IS NOT NULL THEN COALESCE(cc.setup_name || ' - ', '') || cs.name END AS "carrierService", o.total_weight_oz AS "weightOz",
      ${sql.raw(pickupSqlText('o'))} AS "customerPickup",
      EXISTS (SELECT 1 FROM carrier_connections wc WHERE wc.warehouse_id = o.warehouse_id AND wc.is_active) AS "hasCarrier",
      (SELECT COUNT(*) FROM shipments s WHERE s.order_id = o.id AND s.label_type = 'Shipping Label' AND s.label_status = 'Active') AS "activeLabels"
    FROM shipment_orders o
    JOIN warehouses w ON w.id = o.warehouse_id
    LEFT JOIN clients c ON c.id = o.client_id
    LEFT JOIN carrier_connections cc ON cc.id = o.carrier_connection_id
    LEFT JOIN carrier_services cs ON cs.id = o.carrier_service_id
    WHERE o.deleted_at IS NULL AND ${scope} ${statusFilter} ${plan} ${search}
    ORDER BY CASE WHEN (SELECT COUNT(*) FROM shipments s WHERE s.order_id = o.id AND s.label_type = 'Shipping Label' AND s.label_status = 'Active') = 0 THEN 0 ELSE 1 END, o.code DESC
    LIMIT 50`,
  );
  return rows.map(({ customerPickup, hasCarrier, ...r }) => {
    const blockedReason = labelBlockReason(
      r.status,
      Number(r.activeLabels),
      Boolean(customerPickup),
      Boolean(hasCarrier),
    );
    return {
      ...r,
      activeLabels: Number(r.activeLabels),
      weightOz: Number(r.weightOz ?? 0),
      // Only when the missing carrier is what blocks the label: an order blocked first for another
      // reason (status, pickup, an active label) was never going to get one, so the notice skips it.
      noCarrier: blockedReason === NO_CARRIER_REASON,
      blockedReason,
    };
  });
}
