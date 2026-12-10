/**
 * Billable activity the engine emits on its own for VAS fees (fix list F-06), so customer pickups
 * and extra returned units bill without anyone logging a VAS operation by hand:
 *
 *  - A VAS fee on a customer pickup VAS type ("Customer Pickup", "Will call") bills 1 per pickup
 *    order shipped (picked up) in the period, referenced by the SO code.
 *  - A VAS fee on a "Return Additional Item" VAS type bills every restocked return unit after the
 *    return's first unit (`additionalUnits`), referenced by the RMA code.
 *
 * A VAS operation logged by hand on the same VAS type for the same SO or RMA wins: that order gets
 * no automatic activity, so a hand-logged pickup is never billed twice.
 */
import { sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { dbAll, dbGet } from '@/server/db/sql';
import { additionalUnits, autoVasKind, pickupSqlText } from '@/lib/customer-pickup';
import type { Activity, EngineFee, Scope } from './billing-engine';

type Raw = Record<string, unknown>;

const num = (v: unknown): number => Number(v ?? 0) || 0;
const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/** No hand-logged operation of this VAS type names the order (in any period). */
const notHandLogged = (alias: string, vasTypeId: string, codes: string) =>
  sql`NOT EXISTS (SELECT 1 FROM vas_operations v WHERE v.client_id = ${sql.raw(alias)}.client_id AND v.vas_type_id = ${vasTypeId}
      AND v.reference_number IN (${sql.raw(codes)}))`;

async function pickupActivity(
  db: AppDb,
  sc: Scope,
  fee: EngineFee & { vasTypeId: string },
): Promise<Activity[]> {
  const rows = await dbAll<Raw>(
    db,
    sql`SELECT so.id, so.shipped_at AS at, so.code AS "soCode" FROM shipment_orders so
    WHERE so.client_id = ${sc.clientId} AND so.warehouse_id = ${sc.warehouseId} AND so.deleted_at IS NULL
      AND so.shipped_at >= ${sc.from} AND so.shipped_at < ${sc.to} AND ${sql.raw(pickupSqlText('so'))}
      AND ${notHandLogged('so', fee.vasTypeId, 'so.code')}
    ORDER BY so.shipped_at, so.code`,
  );
  return rows.map((r) => ({
    quantity: 1,
    activityDate: sc.localDay(r.at),
    referenceNumber: str(r.soCode),
    sku: null,
    lpNumber: null,
    facts: { totalPrice: false },
  }));
}

/**
 * Restocked return receipts in the period: not damaged or quarantined (no damage reason) and not
 * disposed (a disposal removes the receipt's units with an Inventory Adjustment). `prior` counts
 * every unit received on the return before this receipt, whatever its disposition.
 */
async function returnAdditionalActivity(
  db: AppDb,
  sc: Scope,
  fee: EngineFee & { vasTypeId: string },
): Promise<Activity[]> {
  const rows = await dbAll<Raw>(
    db,
    sql`SELECT r.id, r.received_at AS at, r.uom_quantity AS qty, ro.rma_code AS "rmaCode",
      (SELECT p.sku FROM products p WHERE p.id = r.product_id) AS sku,
      COALESCE((SELECT SUM(r2.uom_quantity) FROM receipts r2 WHERE r2.return_order_id = r.return_order_id AND r2.type = 'Return'
        AND r2.cancelled_at IS NULL AND (r2.received_at < r.received_at OR (r2.received_at = r.received_at AND r2.master_id < r.master_id))), 0) AS prior
    FROM receipts r JOIN return_orders ro ON ro.id = r.return_order_id
    WHERE r.client_id = ${sc.clientId} AND r.warehouse_id = ${sc.warehouseId} AND r.type = 'Return' AND r.cancelled_at IS NULL
      AND r.received_at >= ${sc.from} AND r.received_at < ${sc.to} AND r.damage_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM inventory_transactions it WHERE it.receipt_id = r.id AND it.type = 'Inventory Adjustment')
      AND ${notHandLogged('r', fee.vasTypeId, `ro.rma_code, COALESCE((SELECT so.code FROM shipment_orders so WHERE so.id = ro.shipment_order_id), '')`)}
    ORDER BY r.received_at, r.master_id`,
  );
  return rows.flatMap((r) => {
    const quantity = additionalUnits(num(r.prior), num(r.qty));
    if (quantity <= 0) return [];
    return [
      {
        quantity,
        activityDate: sc.localDay(r.at),
        referenceNumber: str(r.rmaCode),
        sku: str(r.sku),
        lpNumber: null,
        facts: { totalPrice: false },
      },
    ];
  });
}

/** Automatic activity for a VAS fee, by its VAS type's name; none for any other VAS type. */
export async function autoVasActivity(db: AppDb, sc: Scope, fee: EngineFee): Promise<Activity[]> {
  if (!fee.vasTypeId) return [];
  const type = await dbGet<{ name: string }>(
    db,
    sql`SELECT name FROM lookup_values WHERE id = ${fee.vasTypeId} AND type = 'vas_type'`,
  );
  const withType = { ...fee, vasTypeId: fee.vasTypeId };
  switch (autoVasKind(type?.name)) {
    case 'customerPickup':
      return await pickupActivity(db, sc, withType);
    case 'returnAdditionalItem':
      return await returnAdditionalActivity(db, sc, withType);
    default:
      return [];
  }
}
