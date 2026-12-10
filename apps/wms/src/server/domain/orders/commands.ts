/**
 * Shipment-order status commands: cancel (reason required; deallocates), hold, release,
 * change warehouse, backorder, soft delete, unmerge. Bulk commands return per-id results.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SoStatus } from '@/lib/enums';
import { isOneOf, SO_STATUSES } from '@/lib/enums';
import * as schema from '@/server/db/schema';
import { BUILDING_WORK_ORDER_STATUSES, deallocateOrder } from '../allocation';
import { runBulk } from '../bulk';
import { lastFromValue, recordCreate, recordDelete, recordUpdate } from '../change-log';
import { DomainError } from '../errors';
import type { OrderRow } from '../facts';
import { stateMachines } from '../state-machines';
import { nowIso, type BulkResult, type DomainCtx, type Tx } from '../types';
import { loadOrderRow } from './create-update';
import { dbGet, mapSeq } from '@/server/db/sql';

async function setStatus(
  tx: Tx,
  ctx: DomainCtx,
  order: OrderRow,
  status: SoStatus,
  extra: Partial<typeof schema.shipmentOrders.$inferInsert> = {},
): Promise<OrderRow> {
  const after = (
    await tx
      .update(schema.shipmentOrders)
      .set({ ...extra, status, updatedBy: ctx.userId, version: sql`${schema.shipmentOrders.version} + 1` })
      .where(eq(schema.shipmentOrders.id, order.id))
      .returning()
  )[0];
  await recordUpdate(tx, ctx, {
    entityType: 'shipment_order',
    entityId: order.id,
    entityCode: order.code,
    before: { status: order.status, ...pick(order, extra) },
    after: { status, ...pick(after, extra) },
  });
  return after;
}

function pick(row: OrderRow, keys: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(keys)
      .filter((k) => k !== 'updatedBy')
      .map((k) => [k, row[k as keyof OrderRow]]),
  );
}

function assertNoJob(order: OrderRow, action: string): void {
  if (order.jobId)
    throw new DomainError(
      'INVALID_STATE',
      `Order ${order.code} is in a job. Remove it from the job before you ${action} it.`,
    );
}

export async function cancelOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: { ids: readonly string[]; reasonId: string; note?: string | null },
): Promise<BulkResult> {
  if (!input.reasonId) throw new DomainError('VALIDATION', 'A cancel reason is required');
  return await runBulk(tx, input.ids, async (inner, id) => {
    const order = await loadOrderRow(inner, ctx, id);
    stateMachines.shipmentOrder.transition(order.status, 'Cancelled', { reason: input.reasonId });
    assertNoJob(order, 'cancel');
    await deallocateOrder(inner, ctx, order);
    const fresh = await loadOrderRow(inner, ctx, id);
    await inner
      .update(schema.orderLines)
      .set({
        cancelledQuantity: sql`${schema.orderLines.quantity} - ${schema.orderLines.shippedQuantity}`,
        updatedBy: ctx.userId,
      })
      .where(eq(schema.orderLines.orderId, id));
    await setStatus(
      inner,
      ctx,
      fresh,
      stateMachines.shipmentOrder.transition(fresh.status, 'Cancelled', { reason: input.reasonId }),
      {
        // The cancel note is not written into the order's own Note (orders REQ-R3-2): callers log it as a change-log entry / order note.
        cancelReasonId: input.reasonId,
        cancelledAt: nowIso(),
      },
    );
  });
}

export async function holdOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: { ids: readonly string[] },
): Promise<BulkResult> {
  return await runBulk(tx, input.ids, async (inner, id) => {
    const order = await loadOrderRow(inner, ctx, id);
    await setStatus(inner, ctx, order, stateMachines.shipmentOrder.transition(order.status, 'On Hold'));
  });
}

/** Returns held orders to the status they had before the hold. */
export async function releaseOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: { ids: readonly string[] },
): Promise<BulkResult> {
  return await runBulk(tx, input.ids, async (inner, id) => {
    const order = await loadOrderRow(inner, ctx, id);
    if (order.status !== 'On Hold')
      throw new DomainError('INVALID_STATE', `Order ${order.code} is not on hold.`);
    const previous = await lastFromValue(inner, 'shipment_order', id, 'status', 'On Hold');
    const target: SoStatus = previous && isOneOf(SO_STATUSES, previous) ? previous : 'Open';
    await setStatus(
      inner,
      ctx,
      order,
      stateMachines.shipmentOrder.transition(order.status, target, { previousStatus: target }),
    );
  });
}

export async function changeWarehouse(
  tx: Tx,
  ctx: DomainCtx,
  input: { ids: readonly string[]; warehouseId: string },
): Promise<BulkResult> {
  const wh = (
    await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, input.warehouseId)).limit(1)
  )[0];
  if (!wh || !wh.isActive) throw new DomainError('VALIDATION', 'Warehouse not found or inactive');
  if (ctx.scope && !ctx.scope.warehouseIds.includes(wh.id))
    throw new DomainError('NOT_FOUND', 'Warehouse not found');
  return await runBulk(tx, input.ids, async (inner, id) => {
    const order = await loadOrderRow(inner, ctx, id);
    if (order.warehouseId === wh.id)
      throw new DomainError('VALIDATION', `Order ${order.code} is already in warehouse ${wh.code}.`);
    assertNoJob(order, 'move');
    if (!['Open', 'Shortage', 'On Hold'].includes(order.status)) {
      throw new DomainError(
        'INVALID_STATE',
        `Only Open, Shortage or On Hold orders can change warehouse; ${order.code} is ${order.status}.`,
      );
    }
    const allocated =
      (
        await inner
          .select({ n: sql<number>`COALESCE(SUM(${schema.orderLines.allocatedQuantity}), 0)` })
          .from(schema.orderLines)
          .where(eq(schema.orderLines.orderId, id))
          .limit(1)
      )[0]?.n ?? 0;
    if (Number(allocated) > 0) await deallocateOrder(inner, ctx, order);
    const fresh = await loadOrderRow(inner, ctx, id);
    const after = (
      await inner
        .update(schema.shipmentOrders)
        .set({
          warehouseId: wh.id,
          updatedBy: ctx.userId,
          version: sql`${schema.shipmentOrders.version} + 1`,
        })
        .where(eq(schema.shipmentOrders.id, id))
        .returning()
    )[0];
    await recordUpdate(inner, ctx, {
      entityType: 'shipment_order',
      entityId: id,
      entityCode: order.code,
      before: { warehouseId: fresh.warehouseId },
      after: { warehouseId: after.warehouseId },
    });
  });
}

/**
 * Splits the unallocated quantity of a Shortage order into a child back order
 * (`masterOrderId` = parent). The parent keeps what is allocated and becomes Ready to Pick.
 */
export async function createBackorder(tx: Tx, ctx: DomainCtx, input: { orderId: string }): Promise<OrderRow> {
  const parent = await loadOrderRow(tx, ctx, input.orderId);
  if (parent.status !== 'Shortage')
    throw new DomainError(
      'INVALID_STATE',
      `Only Shortage orders can be back-ordered; ${parent.code} is ${parent.status}.`,
    );
  const lines = await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, parent.id));
  const remainder = lines
    .map((l) => ({ line: l, qty: l.quantity - l.cancelledQuantity - l.allocatedQuantity }))
    .filter((x) => x.qty > 0);
  if (remainder.length === 0)
    throw new DomainError('INVALID_STATE', `Order ${parent.code} has no unallocated quantity.`);
  if (lines.every((l) => l.allocatedQuantity === 0))
    throw new DomainError(
      'INVALID_STATE',
      'Nothing is allocated; the whole order would move to the back order. Allocate stock first.',
    );
  const n =
    (
      await tx
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.shipmentOrders)
        .where(eq(schema.shipmentOrders.masterOrderId, parent.id))
        .limit(1)
    )[0]?.n ?? 0;
  const now = nowIso();
  const child = (
    await tx
      .insert(schema.shipmentOrders)
      .values({
        ...parent,
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        version: 1,
        code: `${parent.code}-BO${Number(n) + 1}`,
        status: 'Open',
        isBackOrder: true,
        masterOrderId: parent.id,
        jobId: null,
        trackingNumber: null,
        trackingNumbers: null,
        pickShortStatus: 'None',
        packShortStatus: 'None',
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
        totalQuantity: remainder.filter((r) => !r.line.kitParentLineId).reduce((s, r) => s + r.qty, 0),
      })
      .returning()
  )[0];
  for (const { line, qty } of remainder) {
    // Kit to Order component lines are trimmed with their kit line; the back order gets the kit line
    // and explodes it again when it is allocated.
    if (!line.kitParentLineId)
      await tx.insert(schema.orderLines).values({
        orderId: child.id,
        productId: line.productId,
        quantity: qty,
        unitPrice: line.unitPrice,
        packType: line.packType,
        uomRatio: line.uomRatio,
        lotNumber: line.lotNumber,
        expiryDate: line.expiryDate,
        productionDate: line.productionDate,
        damageReason: line.damageReason,
        lineNote1: line.lineNote1,
        lineNote2: line.lineNote2,
        lineNote3: line.lineNote3,
        originalOrderCode: parent.code,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      });
    if (line.allocatedQuantity === 0) {
      await tx.delete(schema.orderLineShortages).where(eq(schema.orderLineShortages.orderLineId, line.id));
      await tx.delete(schema.orderLines).where(eq(schema.orderLines.id, line.id));
    } else {
      await tx
        .update(schema.orderLines)
        .set({ quantity: line.allocatedQuantity + line.cancelledQuantity, updatedBy: ctx.userId })
        .where(eq(schema.orderLines.id, line.id));
    }
  }
  await moveKitWorkOrdersToBackorder(tx, ctx, {
    parentId: parent.id,
    childId: child.id,
    kitProductIds: remainder.filter((r) => !r.line.kitParentLineId).map((r) => r.line.productId),
  });
  await tx
    .update(schema.orderLineShortages)
    .set({ resolvedAt: nowIso() })
    .where(
      and(eq(schema.orderLineShortages.orderId, parent.id), isNull(schema.orderLineShortages.resolvedAt)),
    );
  await setStatus(tx, ctx, parent, stateMachines.shipmentOrder.transition(parent.status, 'Ready to Pick'), {
    totalQuantity: parent.totalQuantity - child.totalQuantity,
  });
  await recordCreate(tx, ctx, { entityType: 'shipment_order', entityId: child.id, entityCode: child.code });
  return child;
}

/**
 * F-86: a Build for SO work order still building kits for a line that moves to the back order now
 * builds them for the back order, so completing it allocates the back order (the order that still
 * needs the kits) and not the parent, which ships without them.
 */
async function moveKitWorkOrdersToBackorder(
  tx: Tx,
  ctx: DomainCtx,
  input: { parentId: string; childId: string; kitProductIds: readonly string[] },
): Promise<void> {
  if (input.kitProductIds.length === 0) return;
  const wo = schema.workOrders;
  const moved = await tx
    .update(wo)
    .set({ shipmentOrderId: input.childId, updatedBy: ctx.userId, version: sql`${wo.version} + 1` })
    .where(
      and(
        eq(wo.shipmentOrderId, input.parentId),
        eq(wo.buildFor, 'SO'),
        inArray(wo.status, [...BUILDING_WORK_ORDER_STATUSES]),
        inArray(wo.kitProductId, [...new Set(input.kitProductIds)]),
      ),
    )
    .returning({ id: wo.id, code: wo.code });
  for (const w of moved)
    await recordUpdate(tx, ctx, {
      entityType: 'work_order',
      entityId: w.id,
      entityCode: w.code,
      before: { shipmentOrderId: input.parentId },
      after: { shipmentOrderId: input.childId },
    });
}

/** Soft delete: Open orders without jobs or allocations only. */
export async function deleteOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: { ids: readonly string[] },
): Promise<BulkResult> {
  return await runBulk(tx, input.ids, async (inner, id) => {
    const order = await loadOrderRow(inner, ctx, id);
    if (order.status !== 'Open')
      throw new DomainError(
        'INVALID_STATE',
        `Only Open orders can be deleted; ${order.code} is ${order.status}.`,
      );
    assertNoJob(order, 'delete');
    await inner
      .update(schema.shipmentOrders)
      .set({ deletedAt: nowIso(), updatedBy: ctx.userId })
      .where(eq(schema.shipmentOrders.id, id));
    await recordDelete(inner, ctx, { entityType: 'shipment_order', entityId: id, entityCode: order.code });
  });
}

/**
 * Merges Open orders into a master (M03 Order Merge waves; inverse of `unmergeOrder`):
 * child lines are copied onto the master with `originalOrderCode` = child code, children go
 * On Hold with `mergedIntoOrderId` = master, the master gets `isMerged` and recomputed totals.
 * Every order must be Open, unmerged, outside a job, and share the master's warehouse and client.
 */
export async function mergeOrders(
  tx: Tx,
  ctx: DomainCtx,
  input: { masterOrderId: string; childOrderIds: readonly string[] },
): Promise<{ merged: readonly string[] }> {
  const master = await loadOrderRow(tx, ctx, input.masterOrderId);
  const childIds = [...new Set(input.childOrderIds)].filter((id) => id !== master.id);
  if (childIds.length === 0)
    throw new DomainError('VALIDATION', 'Choose at least one order to merge into the master.');
  if (master.status !== 'Open')
    throw new DomainError(
      'INVALID_STATE',
      `Only Open orders can be merged; ${master.code} is ${master.status}.`,
    );
  if (master.mergedIntoOrderId)
    throw new DomainError('INVALID_STATE', `Order ${master.code} is already merged into another order.`);
  assertNoJob(master, 'merge');
  const children = await mapSeq(childIds, async (id) => await loadOrderRow(tx, ctx, id));
  for (const child of children) {
    if (child.status !== 'Open')
      throw new DomainError(
        'INVALID_STATE',
        `Only Open orders can be merged; ${child.code} is ${child.status}.`,
      );
    if (child.isMerged || child.mergedIntoOrderId)
      throw new DomainError('INVALID_STATE', `Order ${child.code} is already part of a merge.`);
    if (child.warehouseId !== master.warehouseId || child.clientId !== master.clientId) {
      throw new DomainError(
        'VALIDATION',
        `Order ${child.code} belongs to another warehouse or client than ${master.code}.`,
      );
    }
    assertNoJob(child, 'merge');
  }
  for (const child of children) {
    const lines = await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, child.id));
    for (const line of lines) {
      const qty = line.quantity - line.cancelledQuantity;
      if (qty <= 0) continue;
      await tx.insert(schema.orderLines).values({
        orderId: master.id,
        productId: line.productId,
        quantity: qty,
        unitPrice: line.unitPrice,
        packType: line.packType,
        uomRatio: line.uomRatio,
        lotNumber: line.lotNumber,
        expiryDate: line.expiryDate,
        originalOrderCode: child.code,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      });
    }
    const held = stateMachines.shipmentOrder.transition(child.status, 'On Hold');
    await tx
      .update(schema.shipmentOrders)
      .set({
        status: held,
        mergedIntoOrderId: master.id,
        updatedBy: ctx.userId,
        version: sql`${schema.shipmentOrders.version} + 1`,
      })
      .where(eq(schema.shipmentOrders.id, child.id));
    await recordUpdate(tx, ctx, {
      entityType: 'shipment_order',
      entityId: child.id,
      entityCode: child.code,
      before: { status: child.status, mergedIntoOrderId: null },
      after: { status: held, mergedIntoOrderId: master.code },
    });
  }
  const units =
    (
      await dbGet<{ q: number }>(
        tx,
        sql`SELECT COALESCE(SUM(quantity - cancelled_quantity), 0) AS q FROM order_lines WHERE order_id = ${master.id}`,
      )
    )?.q ?? 0;
  await tx
    .update(schema.shipmentOrders)
    .set({
      isMerged: true,
      totalQuantity: Number(units),
      updatedBy: ctx.userId,
      version: sql`${schema.shipmentOrders.version} + 1`,
    })
    .where(eq(schema.shipmentOrders.id, master.id));
  await recordUpdate(tx, ctx, {
    entityType: 'shipment_order',
    entityId: master.id,
    entityCode: master.code,
    before: { isMerged: master.isMerged, totalQuantity: master.totalQuantity },
    after: { isMerged: true, totalQuantity: Number(units) },
  });
  return { merged: children.map((c) => c.id) };
}

/**
 * Undoes an order merge. Merge contract (M03 Order Merge waves): merged children are put
 * On Hold with `mergedIntoOrderId` = master, and master lines copied from a child carry
 * `originalOrderCode` = child code. Unmerge removes those master lines and releases the
 * children; a master left without lines is soft-deleted.
 */
export async function unmergeOrder(
  tx: Tx,
  ctx: DomainCtx,
  input: { orderId: string },
): Promise<{ restored: readonly string[] }> {
  const master = await loadOrderRow(tx, ctx, input.orderId);
  if (!master.isMerged) throw new DomainError('INVALID_STATE', `Order ${master.code} is not a merged order.`);
  if (!['Open', 'Shortage', 'On Hold'].includes(master.status))
    throw new DomainError('INVALID_STATE', `Order ${master.code} is ${master.status} and can't be unmerged.`);
  assertNoJob(master, 'unmerge');
  await deallocateOrder(tx, ctx, master);
  const children = await tx
    .select()
    .from(schema.shipmentOrders)
    .where(eq(schema.shipmentOrders.mergedIntoOrderId, master.id));
  for (const child of children) {
    const childLines = await tx
      .select({ id: schema.orderLines.id })
      .from(schema.orderLines)
      .where(
        and(eq(schema.orderLines.orderId, master.id), eq(schema.orderLines.originalOrderCode, child.code)),
      );
    for (const l of childLines) {
      await tx.delete(schema.orderLineShortages).where(eq(schema.orderLineShortages.orderLineId, l.id));
      await tx.delete(schema.orderLines).where(eq(schema.orderLines.id, l.id));
    }
    const released =
      child.status === 'On Hold'
        ? stateMachines.shipmentOrder.transition(child.status, 'Open', { previousStatus: 'Open' })
        : child.status;
    await setStatus(tx, ctx, child, released, { mergedIntoOrderId: null });
  }
  const left =
    (
      await tx
        .select({ n: sql<number>`COUNT(*)` })
        .from(schema.orderLines)
        .where(eq(schema.orderLines.orderId, master.id))
        .limit(1)
    )[0]?.n ?? 0;
  const fresh = await loadOrderRow(tx, ctx, master.id);
  await tx
    .update(schema.shipmentOrders)
    .set({ isMerged: false, ...(Number(left) === 0 ? { deletedAt: nowIso() } : {}), updatedBy: ctx.userId })
    .where(eq(schema.shipmentOrders.id, master.id));
  if (Number(left) === 0)
    await recordDelete(tx, ctx, {
      entityType: 'shipment_order',
      entityId: master.id,
      entityCode: master.code,
    });
  else
    await recordUpdate(tx, ctx, {
      entityType: 'shipment_order',
      entityId: master.id,
      entityCode: master.code,
      before: { isMerged: fresh.isMerged },
      after: { isMerged: false },
    });
  return { restored: children.map((c) => c.id) };
}
