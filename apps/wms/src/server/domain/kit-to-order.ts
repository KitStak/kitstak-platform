/**
 * Kit to Order (fix list F-01). A Kit to Order kit has no stock of its own: it is assembled per
 * order from its components. At allocation each kit line is exploded into one component line per
 * BOM row (`kit_parent_line_id` = the kit line, `kit_product_id` = the kit, quantity = kit qty x
 * component qty). The component lines carry the allocations, so picking, packing and shipping work
 * on them like on any other line; the kit line stays on the order as the customer placed it and its
 * allocated / picked / packed / shipped quantities are derived as whole kits from its components.
 * Component lines that never got stock are removed again when the order is deallocated, so an Open
 * order looks as it was entered.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { OPEN_SO_STATUSES } from './atp';
import type { OrderLineRow, OrderRow } from './facts';
import type { DomainCtx, Tx } from './types';

export const KIT_TO_ORDER = 'Kit to Order';

/** Ids of the kit lines that have been exploded into component lines. */
export function kitParentIds(lines: readonly OrderLineRow[]): Set<string> {
  return new Set(lines.flatMap((l) => (l.kitParentLineId ? [l.kitParentLineId] : [])));
}

/** The order as the customer placed it: exploded component lines left out. */
export function orderedLines<L extends Pick<OrderLineRow, 'kitParentLineId'>>(lines: readonly L[]): L[] {
  return lines.filter((l) => !l.kitParentLineId);
}

/** The lines that carry stock: exploded kit lines left out (their components carry it). */
export function stockLines(lines: readonly OrderLineRow[]): OrderLineRow[] {
  const parents = kitParentIds(lines);
  return lines.filter((l) => !parents.has(l.id));
}

/**
 * Explodes every Kit to Order line of the order that has not been exploded yet and holds no stock
 * of its own. Returns the order's lines after the change.
 */
export async function explodeKitLines(
  tx: Tx,
  ctx: DomainCtx,
  order: OrderRow,
  lines: readonly OrderLineRow[],
): Promise<OrderLineRow[]> {
  const parents = kitParentIds(lines);
  const open = lines.filter(
    (l) =>
      !l.kitParentLineId &&
      !parents.has(l.id) &&
      l.quantity - l.cancelledQuantity - l.shippedQuantity > 0 &&
      l.allocatedQuantity === 0 &&
      l.pickedQuantity === 0,
  );
  if (open.length === 0) return [...lines];
  const kits = await tx
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(
      and(
        inArray(schema.products.id, [...new Set(open.map((l) => l.productId))]),
        eq(schema.products.isKit, true),
        eq(schema.products.kitType, KIT_TO_ORDER),
      ),
    );
  if (kits.length === 0) return [...lines];
  const kitIds = new Set(kits.map((k) => k.id));
  const bom = await tx
    .select()
    .from(schema.kitComponents)
    .where(inArray(schema.kitComponents.kitProductId, [...kitIds]));
  let added = false;
  for (const line of open.filter((l) => kitIds.has(l.productId))) {
    const components = bom.filter((b) => b.kitProductId === line.productId && b.quantity > 0);
    if (components.length === 0) continue;
    await tx.insert(schema.orderLines).values(
      components.map((c) => ({
        orderId: order.id,
        productId: c.componentProductId,
        quantity: line.quantity * c.quantity,
        cancelledQuantity: line.cancelledQuantity * c.quantity,
        unitPrice: 0,
        packType: c.packType,
        uomRatio: 1,
        kitProductId: line.productId,
        kitParentLineId: line.id,
        kitComponentQty: c.quantity,
        originalOrderCode: line.originalOrderCode,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })),
    );
    added = true;
  }
  if (!added) return [...lines];
  return await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, order.id));
}

const PROGRESS = [
  'allocatedQuantity',
  'pickedQuantity',
  'sortedQuantity',
  'packedQuantity',
  'loadedQuantity',
  'shippedQuantity',
] as const;

/** Whole kits covered by the component lines, for one progress column. */
export function wholeKits(children: readonly OrderLineRow[], column: (typeof PROGRESS)[number]): number {
  if (children.length === 0) return 0;
  return Math.min(...children.map((c) => Math.floor(c[column] / Math.max(1, c.kitComponentQty ?? 1))));
}

/** Re-derives each exploded kit line's progress (whole kits) from its component lines. */
export async function syncKitParents(tx: Tx, ctx: DomainCtx, orderId: string): Promise<void> {
  const lines = await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, orderId));
  for (const parentId of kitParentIds(lines)) {
    const parent = lines.find((l) => l.id === parentId);
    if (!parent) continue;
    const children = lines.filter((l) => l.kitParentLineId === parentId);
    const next = Object.fromEntries(PROGRESS.map((c) => [c, wholeKits(children, c)])) as Record<
      (typeof PROGRESS)[number],
      number
    >;
    if (PROGRESS.every((c) => parent[c] === next[c])) continue;
    await tx
      .update(schema.orderLines)
      .set({ ...next, updatedBy: ctx.userId })
      .where(eq(schema.orderLines.id, parentId));
  }
}

/** Same as `syncKitParents`, starting from one line (no-op for a line that is not a component line). */
export async function syncKitParentOf(tx: Tx, ctx: DomainCtx, lineId: string): Promise<void> {
  const line = (
    await tx
      .select({ orderId: schema.orderLines.orderId, parent: schema.orderLines.kitParentLineId })
      .from(schema.orderLines)
      .where(eq(schema.orderLines.id, lineId))
      .limit(1)
  )[0];
  if (line?.parent) await syncKitParents(tx, ctx, line.orderId);
}

const idle = (l: OrderLineRow): boolean => PROGRESS.every((c) => l[c] === 0);

/**
 * Removes the component lines of kit lines whose components hold no stock and made no progress
 * (after a deallocation), so the order is back to its kit lines. Returns the removed line count.
 */
export async function removeIdleKitChildren(tx: Tx, ctx: DomainCtx, orderId: string): Promise<number> {
  const lines = await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, orderId));
  const drop: string[] = [];
  for (const parentId of kitParentIds(lines)) {
    const children = lines.filter((l) => l.kitParentLineId === parentId);
    if (children.every(idle)) drop.push(...children.map((c) => c.id));
  }
  if (drop.length === 0) return 0;
  await tx.delete(schema.orderLineShortages).where(inArray(schema.orderLineShortages.orderLineId, drop));
  await tx.delete(schema.orderLines).where(inArray(schema.orderLines.id, drop));
  await syncKitParents(tx, ctx, orderId);
  // A kit line without component lines holds nothing.
  const parents = [...kitParentIds(lines)].filter(
    (id) => !lines.some((l) => l.kitParentLineId === id && !drop.includes(l.id)),
  );
  if (parents.length > 0)
    await tx
      .update(schema.orderLines)
      .set({
        allocatedQuantity: 0,
        pickedQuantity: 0,
        sortedQuantity: 0,
        packedQuantity: 0,
        loadedQuantity: 0,
        shippedQuantity: 0,
        updatedBy: ctx.userId,
      })
      .where(inArray(schema.orderLines.id, parents));
  return drop.length;
}

/** Open shipment orders (not shipped, cancelled or deleted) with a line of this product. */
export async function openOrdersWithProduct(tx: Tx, productId: string): Promise<number> {
  const o = schema.shipmentOrders;
  const l = schema.orderLines;
  const row = (
    await tx
      .select({ n: sql<number>`COUNT(DISTINCT ${o.id})` })
      .from(l)
      .innerJoin(o, eq(o.id, l.orderId))
      .where(
        and(
          eq(l.productId, productId),
          sql`${l.kitParentLineId} IS NULL`,
          sql`${l.quantity} - ${l.cancelledQuantity} - ${l.shippedQuantity} > 0`,
          sql`${o.deletedAt} IS NULL`,
          inArray(o.status, [...OPEN_SO_STATUSES]),
        ),
      )
      .limit(1)
  )[0];
  return Number(row?.n ?? 0);
}
