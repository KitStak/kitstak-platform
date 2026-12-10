/**
 * Pick / pack short status on a shipment order and its tasks: resolving it (Shipment orders >
 * Resolve pick short, and automatically when a re-pick job finishes the short lines, F-84).
 */
import { and, eq, sql } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { dbGet } from '@/server/db/sql';
import { recordUpdate } from './change-log';
import type { DomainCtx, Tx } from './types';

const so = schema.shipmentOrders;

export type ShortField = 'pickShortStatus' | 'packShortStatus';

/**
 * Sets an Open short status to Resolved and logs it, and resolves the same short on the order's
 * tasks, so the job's short filter and the Pick Short printout drop them too. The caller checks
 * that the order's status is Open.
 */
export async function markShortResolved(
  tx: Tx,
  ctx: DomainCtx,
  order: { readonly id: string; readonly code: string } & Readonly<Record<ShortField, string>>,
  field: ShortField,
): Promise<void> {
  await tx
    .update(so)
    .set({ [field]: 'Resolved', updatedBy: ctx.userId, version: sql`${so.version} + 1` })
    .where(eq(so.id, order.id));
  const t = schema.tasks;
  await tx
    .update(t)
    .set({ [field]: 'Resolved', updatedBy: ctx.userId, version: sql`${t.version} + 1` })
    .where(and(eq(t.orderId, order.id), eq(t[field], 'Open')));
  await recordUpdate(tx, ctx, {
    entityType: 'shipment_order',
    entityId: order.id,
    entityCode: order.code,
    before: { [field]: order[field] },
    after: { [field]: 'Resolved' },
  });
}

/**
 * After a resolution (re-pick) job completes: every order on it whose pick short is Open and
 * whose short lines are now fully picked gets its pick short Resolved. An order with a short
 * line still unpicked (nothing free to re-pick, or the re-pick came up short too) stays Open.
 */
export async function resolvePickShortsAfterRepick(tx: Tx, ctx: DomainCtx, jobId: string): Promise<void> {
  const orders = await tx
    .select({
      id: so.id,
      code: so.code,
      pickShortStatus: so.pickShortStatus,
      packShortStatus: so.packShortStatus,
    })
    .from(schema.jobOrders)
    .innerJoin(so, eq(so.id, schema.jobOrders.orderId))
    .where(and(eq(schema.jobOrders.jobId, jobId), eq(so.pickShortStatus, 'Open')));
  for (const order of orders) {
    // Short tasks without an order line can't be checked, so they keep the flag for a person.
    const unpicked = await dbGet<{ n: number }>(
      tx,
      sql`SELECT 1 AS n FROM tasks t LEFT JOIN order_lines l ON l.id = t.order_line_id
        WHERE t.order_id = ${order.id} AND t.task_type = 'Picking' AND t.pick_short_status = 'Open'
          AND t.status <> 'Cancelled'
          AND (l.id IS NULL OR l.picked_quantity < l.quantity - l.cancelled_quantity)
        LIMIT 1`,
    );
    if (unpicked) continue;
    await markShortResolved(tx, ctx, order, 'pickShortStatus');
  }
}
