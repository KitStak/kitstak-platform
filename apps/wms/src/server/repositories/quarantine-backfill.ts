/**
 * One-time data fix for F-04: return station receives with the Quarantine disposition used to land
 * at the station as plain sellable stock (no damage reason), so allocators could pick them. New
 * receives carry the damage reason "Quarantined" (QUARANTINE_DAMAGE_REASON); this finds the units
 * received before that fix and holds them the same way.
 *
 * A unit counts when its Return receipt (not cancelled, no damage reason) was a Quarantine receive
 * (receipt note "Quarantine · <RMA>", or a legacy note on a line whose disposition is Quarantine)
 * and it is still in the bucket the receipt created: same station location, status Stock, no
 * damage reason. The bucket may hold other units too (e.g. a Restock received to the station), so
 * the quarantined count is what the receipts put there, minus what has since been given a damage
 * reason out of that bucket (an earlier run, or a person), and never more than the bucket holds.
 *
 * The hold goes through `changeAttributes` (Inventory > Change attributes): an "Attributes Change"
 * ledger row, the damaged counter and the location history stay consistent. Only unallocated units
 * are held; allocated ones are reported for manual review. Running it again changes nothing.
 */
import { sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { packRatio } from '@/server/domain/ledger/bucket';
import { systemCtx, type DomainCtx } from '@/server/domain/types';
import { dbAll, withWriteTx } from '@/server/db/sql';
import { changeAttributes } from './inventory-commands';
import { ensureDefaultInventoryReasons } from './inventory-lookups';
import { QUARANTINE_DAMAGE_REASON } from './returns-receive';

export const QUARANTINE_BACKFILL_SOURCE = 'Quarantine data fix';

interface BucketFacts {
  readonly inventoryId: string;
  readonly warehouseId: string;
  readonly warehouse: string;
  readonly rmas: string;
  readonly sku: string;
  readonly lotNumber: string | null;
  readonly location: string;
  readonly onHand: number;
  readonly allocated: number;
  /** Units the Quarantine receipts put in this bucket. */
  readonly received: number;
  /** Units given a damage reason out of this bucket since (an earlier run, or by hand). */
  readonly alreadyHeld: number;
}

export interface QuarantineBackfillRow {
  readonly inventoryId: string;
  readonly warehouseId: string;
  readonly warehouse: string;
  /** RMA codes of the Quarantine receipts behind the bucket, comma separated. */
  readonly rmas: string;
  readonly sku: string;
  readonly lotNumber: string | null;
  readonly location: string;
  readonly onHand: number;
  readonly allocated: number;
  /** Quarantined units still sellable in the bucket. */
  readonly quarantined: number;
  /** Of those, unallocated: what `--apply` holds. */
  readonly toHold: number;
  /** Of those, allocated: left alone, for manual review. */
  readonly needsReview: number;
}

/** Splits a bucket's still-sellable quarantined units into holdable (free) and allocated. PURE. */
export function quarantineSplit(b: {
  readonly onHand: number;
  readonly allocated: number;
  readonly received: number;
  readonly alreadyHeld: number;
}): { quarantined: number; toHold: number; needsReview: number } {
  const remaining = Math.max(0, b.received - b.alreadyHeld);
  const quarantined = Math.max(0, Math.min(remaining, b.onHand));
  const free = Math.max(0, b.onHand - b.allocated);
  const toHold = Math.min(quarantined, free);
  return { quarantined, toHold, needsReview: quarantined - toHold };
}

/** Quarantine receipts whose units are still plain sellable stock at the station. Read only. */
export async function findUnheldQuarantine(db: AppDb): Promise<QuarantineBackfillRow[]> {
  const rows = await dbAll<BucketFacts>(
    db,
    sql`
    WITH q AS (
      SELECT t.to_inventory_id AS inventory_id, r.location_id AS location_id,
        sum(r.uom_quantity)::int AS received,
        string_agg(DISTINCT coalesce(ro.rma_code, '?'), ', ') AS rmas
      FROM receipts r
      JOIN inventory_transactions t ON t.id = r.inventory_transaction_id
      LEFT JOIN return_order_lines rol ON rol.id = r.return_order_line_id
      LEFT JOIN return_orders ro ON ro.id = r.return_order_id
      WHERE r.type = 'Return' AND r.cancelled_at IS NULL AND r.damage_reason IS NULL
        AND t.to_inventory_id IS NOT NULL
        AND (
          r.note LIKE 'Quarantine · %'
          OR (
            rol.disposition = 'Quarantine'
            AND coalesce(r.note, '') NOT LIKE 'Restock · %'
            AND coalesce(r.note, '') NOT LIKE 'Damaged · %'
            AND coalesce(r.note, '') NOT LIKE 'Dispose · %'
          )
        )
      GROUP BY t.to_inventory_id, r.location_id
    ),
    held AS (
      SELECT t.from_inventory_id AS inventory_id, sum(t.uom_qty)::int AS held
      FROM inventory_transactions t
      WHERE t.type = 'Attributes Change' AND t.from_damage_reason IS NULL AND t.to_damage_reason IS NOT NULL
        AND t.from_inventory_id IN (SELECT inventory_id FROM q)
      GROUP BY t.from_inventory_id
    )
    SELECT i.id AS "inventoryId", i.warehouse_id AS "warehouseId", w.code AS "warehouse", q.rmas AS "rmas",
      p.sku AS "sku", i.lot_number AS "lotNumber", l.code AS "location",
      i.on_hand AS "onHand", i.allocated AS "allocated",
      q.received AS "received", coalesce(held.held, 0)::int AS "alreadyHeld"
    FROM q
    JOIN inventory i ON i.id = q.inventory_id AND i.location_id = q.location_id
    JOIN products p ON p.id = i.product_id
    JOIN locations l ON l.id = i.location_id
    JOIN warehouses w ON w.id = i.warehouse_id
    LEFT JOIN held ON held.inventory_id = i.id
    WHERE i.status = 'Stock' AND i.damage_reason IS NULL AND i.on_hand > 0
    ORDER BY w.code, l.code, p.sku, i.lot_number`,
  );
  return rows
    .map((b) => ({
      inventoryId: b.inventoryId,
      warehouseId: b.warehouseId,
      warehouse: b.warehouse,
      rmas: b.rmas,
      sku: b.sku,
      lotNumber: b.lotNumber,
      location: b.location,
      onHand: Number(b.onHand),
      allocated: Number(b.allocated),
      ...quarantineSplit({
        onHand: Number(b.onHand),
        allocated: Number(b.allocated),
        received: Number(b.received),
        alreadyHeld: Number(b.alreadyHeld),
      }),
    }))
    .filter((r) => r.quarantined > 0);
}

export interface QuarantineBackfillResult {
  /** Rows found before the fix. */
  readonly found: readonly QuarantineBackfillRow[];
  /** Units held per bucket. */
  readonly held: readonly { readonly row: QuarantineBackfillRow; readonly units: number }[];
  /** Allocated quarantined units left as they are. */
  readonly review: readonly QuarantineBackfillRow[];
  /** Buckets the hold was refused for (count lock, ...), with the reason. */
  readonly failed: readonly { readonly row: QuarantineBackfillRow; readonly message: string }[];
  /** True when the "Quarantined" damage reason had to be added first. */
  readonly reasonAdded: boolean;
}

/**
 * Holds the unallocated quarantined units with the damage reason "Quarantined" (adding that lookup
 * value first when the warehouse lacks it). Idempotent.
 */
export async function holdUnheldQuarantine(
  db: AppDb,
  ctx: DomainCtx = systemCtx(QUARANTINE_BACKFILL_SOURCE),
): Promise<QuarantineBackfillResult> {
  return await withWriteTx(db, async (tx) => {
    const found = await findUnheldQuarantine(tx);
    const review = found.filter((r) => r.needsReview > 0);
    const todo = found.filter((r) => r.toHold > 0);
    const added = todo.length
      ? await ensureDefaultInventoryReasons(tx, [{ type: 'damage_reason', name: QUARANTINE_DAMAGE_REASON }])
      : [];
    const held: { row: QuarantineBackfillRow; units: number }[] = [];
    const failed: { row: QuarantineBackfillRow; message: string }[] = [];
    for (const row of todo) {
      const free = row.onHand - row.allocated;
      let qty: number | undefined;
      let units = row.toHold;
      if (row.toHold < free) {
        // Change attributes takes pack units for a partial change.
        const bucket = (
          await dbAll<{ productId: string; packType: string }>(
            tx,
            sql`SELECT product_id AS "productId", pack_type AS "packType" FROM inventory WHERE id = ${row.inventoryId}`,
          )
        )[0];
        const ratio = bucket ? await packRatio(tx, bucket.productId, bucket.packType) : 1;
        qty = Math.floor(row.toHold / ratio);
        units = qty * ratio;
        if (qty <= 0) {
          failed.push({
            row,
            message: `Fewer than one ${bucket?.packType ?? 'pack'} to hold; review by hand.`,
          });
          continue;
        }
      }
      const res = await changeAttributes(tx, ctx, {
        ids: [row.inventoryId],
        attribute: 'damageReason',
        value: QUARANTINE_DAMAGE_REASON,
        ...(qty !== undefined ? { qty } : {}),
      });
      if (res.failed.length) failed.push({ row, message: res.failed.map((f) => f.message).join('; ') });
      else held.push({ row, units });
    }
    return { found, held, review, failed, reasonAdded: added.length > 0 };
  });
}
