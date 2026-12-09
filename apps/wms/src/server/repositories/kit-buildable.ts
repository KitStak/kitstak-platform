/**
 * Whole kits buildable from usable component stock: free (Stock, undamaged, unallocated) in
 * active, unlocked, allocatable locations. One reading for the product page's Buildable and the
 * order wizard's Kit to Order ATP, so the two never disagree.
 */
import { inArray } from 'drizzle-orm';
import { schema } from '@/server/db';
import type { Tx } from '@/server/domain/types';
import { classifyFree, freeStockRows } from './work-orders-availability';

export interface KitComponentQty {
  readonly productId: string;
  readonly quantity: number;
}

/** Kits a BOM yields from `usableOf(componentId)` units; 0 for an empty or zero-quantity BOM. */
export function buildableFrom(
  components: readonly KitComponentQty[],
  usableOf: (productId: string) => number,
): number {
  if (components.length === 0) return 0;
  return Math.max(
    0,
    Math.min(...components.map((c) => (c.quantity > 0 ? Math.floor(usableOf(c.productId) / c.quantity) : 0))),
  );
}

/** Usable free units per component product in one warehouse. */
export async function usableComponentStock(
  db: Tx,
  warehouseId: string,
  productIds: readonly string[],
): Promise<Map<string, number>> {
  const usable = new Map<string, number>();
  for (const r of await freeStockRows(db, { warehouseId, productIds })) {
    if (classifyFree(r) !== 'usable') continue;
    usable.set(r.productId, (usable.get(r.productId) ?? 0) + r.free);
  }
  return usable;
}

/** Buildable kits per kit product in one warehouse. */
export async function buildableKitsIn(
  db: Tx,
  warehouseId: string,
  kitIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (kitIds.length === 0) return out;
  const kc = schema.kitComponents;
  const bom = await db
    .select({ kitId: kc.kitProductId, productId: kc.componentProductId, quantity: kc.quantity })
    .from(kc)
    .where(inArray(kc.kitProductId, [...kitIds]));
  const usable = await usableComponentStock(db, warehouseId, [...new Set(bom.map((b) => b.productId))]);
  for (const kitId of kitIds)
    out.set(
      kitId,
      buildableFrom(
        bom.filter((b) => b.kitId === kitId),
        (id) => usable.get(id) ?? 0,
      ),
    );
  return out;
}
