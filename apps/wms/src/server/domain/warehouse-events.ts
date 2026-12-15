import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { listRecordLinks } from '@kitstak/db/record-links';
import { publishWorkflow, type Executor } from '@kitstak/events';
import { decimalToCents } from '@kitstak/programs-engine/money';
import { dayInZone } from '@/lib/grid-defs/receiving/po-schemas';
import {
  clients,
  warehouses,
  purchaseOrderLines,
  type shipments,
  type shipmentOrders,
  type orderLines,
} from '@/server/db/schema';
import { orgIdForDb } from '@/server/tenancy/registry';
import type { WorkOrderRecord } from '@/server/repositories/work-orders';
import type { ReceiptRow } from './ledger/receipts';
import { checkScope, type Tx, type DomainCtx } from './types';

type Shipment = typeof shipments.$inferSelect;
type Order = typeof shipmentOrders.$inferSelect;
type Line = Pick<typeof orderLines.$inferSelect, 'orderId' | 'shippedQuantity' | 'kitParentLineId'>;

async function emitting(tx: Tx, ctx: DomainCtx, record: { warehouseId: string; clientId: string }) {
  const selected = process.env.KITSTAK_WMS_EVENTS_PREVIEW_ORG;
  if (
    !selected ||
    !ctx.userId ||
    !(process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test'))
  )
    return null;
  const tenantId = await orgIdForDb(tx);
  if (!tenantId || tenantId !== selected) return null;
  checkScope(ctx, record, 'Warehouse workflow');
  return {
    tenantId,
    actorId: ctx.userId,
    source: 'wms' as const,
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
  };
}

export async function publishReleasedOrder(tx: Tx, ctx: DomainCtx, wo: WorkOrderRecord) {
  const event = await emitting(tx, ctx, wo);
  if (!event) return;
  const db = tx as unknown as Executor;
  const links = await listRecordLinks(
    db,
    event.tenantId,
    { type: 'wms_work_order', id: wo.id },
    { relation: 'created_from', otherType: 'pm_build' },
  );
  const builds = new Set(links.map((l) => (l.from.type === 'pm_build' ? l.from.id : l.to.id)));
  if (builds.size > 1) throw new Error('Ambiguous work order build');
  const [warehouse] = await tx
    .select({ timezone: warehouses.timezone })
    .from(warehouses)
    .where(eq(warehouses.id, wo.warehouseId))
    .limit(1);
  if (!warehouse) throw new Error('Warehouse unavailable');
  await publishWorkflow(db, event.tenantId, 'wms', {
    ...event,
    type: 'work_order.released.v1',
    entityType: 'work_order',
    entityId: wo.id,
    entityVersion: wo.version,
    payload: {
      workOrderId: wo.id,
      code: wo.code,
      customerId: wo.clientId,
      buildId: [...builds][0] ?? null,
      kitItemId: wo.kitProductId,
      quantity: wo.requestedQty,
      warehouseId: wo.warehouseId,
      dueOn: wo.plannedFinishAt ? dayInZone(wo.plannedFinishAt, warehouse.timezone) : null,
    },
  });
}

/** Expected is the outstanding line quantity just before this receipt. Unplanned SKU lines expect zero. */
export async function publishReceivedStock(
  tx: Tx,
  ctx: DomainCtx,
  receipt: Pick<
    ReceiptRow,
    | 'warehouseId'
    | 'clientId'
    | 'purchaseOrderId'
    | 'purchaseOrderLineId'
    | 'productId'
    | 'id'
    | 'quantity'
    | 'uomQuantity'
    | 'receivedAt'
    | 'damageReason'
  >,
) {
  if (!receipt.purchaseOrderId) return;
  const event = await emitting(tx, ctx, receipt);
  if (!event) return;
  let expected = 0;
  if (receipt.purchaseOrderLineId) {
    const [line] = await tx
      .select({
        ordered: purchaseOrderLines.orderedQuantity,
        received: purchaseOrderLines.receivedQuantity,
        ratio: purchaseOrderLines.uomQuantity,
      })
      .from(purchaseOrderLines)
      .where(
        and(
          eq(purchaseOrderLines.id, receipt.purchaseOrderLineId),
          eq(purchaseOrderLines.purchaseOrderId, receipt.purchaseOrderId),
          eq(purchaseOrderLines.productId, receipt.productId),
        ),
      )
      .limit(1);
    if (!line) throw new Error('Receipt line unavailable');
    expected = Math.max(0, line.ordered - line.received + receipt.quantity) * line.ratio;
  }
  await publishWorkflow(tx as unknown as Executor, event.tenantId, 'wms', {
    ...event,
    type: 'inventory.received.v1',
    entityType: 'inventory',
    entityId: receipt.id,
    entityVersion: null,
    payload: {
      receiptId: receipt.id,
      purchaseOrderId: receipt.purchaseOrderId,
      customerId: receipt.clientId,
      receivedAt: new Date(receipt.receivedAt).toISOString(),
      lines: [
        {
          itemId: receipt.productId,
          expected,
          received: receipt.uomQuantity,
          damaged: receipt.damageReason !== null ? receipt.uomQuantity : 0,
        },
      ],
    },
  });
}

/** Confirmation describes the completed order. Never double-count kit components or invent a parcel ID. */
export async function publishConfirmedShipment(
  tx: Tx,
  ctx: DomainCtx,
  order: Order,
  lines: Line[],
  at: Date,
  loadLabels: () => Promise<Shipment[]>,
) {
  const event = await emitting(tx, ctx, order);
  if (!event) return;
  if (lines.some((l) => l.orderId !== order.id)) throw new Error('Shipment line scope mismatch');
  const labels = await loadLabels();
  if (
    labels.some(
      (l) => l.orderId !== order.id || l.clientId !== order.clientId || l.warehouseId !== order.warehouseId,
    )
  )
    throw new Error('Shipment scope mismatch');
  const [customer] = await tx
    .select({ currency: clients.currency })
    .from(clients)
    .where(eq(clients.id, order.clientId))
    .limit(1);
  if (!customer) throw new Error('Shipment customer unavailable');
  const currencies = new Set(labels.map((l) => l.currency));
  const carriers = new Set(labels.map((l) => l.carrierCode));
  const tracking = new Set(labels.map((l) => l.masterTrackingNumber || l.trackingNumber));
  if (!labels.length) {
    if (order.carrier?.trim()) carriers.add(order.carrier.trim());
    for (const n of [order.trackingNumber, ...(order.trackingNumbers ?? [])])
      if (n?.trim()) tracking.add(n.trim());
  }
  const billedTo = order.shippingChargesBillingType;
  const warehousePays = !billedTo?.trim() || billedTo === 'Sender' || billedTo === 'Prepaid';
  const cost =
    warehousePays && currencies.size === 1
      ? labels.reduce((s, l) => s + decimalToCents(l.rate), BigInt(0)).toString()
      : null;
  const units = lines.filter((l) => !l.kitParentLineId).reduce((n, l) => n + l.shippedQuantity, 0);
  await publishWorkflow(tx as unknown as Executor, event.tenantId, 'wms', {
    ...event,
    type: 'shipment.confirmed.v1',
    entityType: 'shipment',
    entityId: order.id,
    entityVersion: order.version,
    payload: {
      shipmentOrderId: order.id,
      customerId: order.clientId,
      shippedAt: at.toISOString(),
      units,
      carrier: carriers.size === 1 ? [...carriers][0]! : null,
      tracking: tracking.size === 1 ? [...tracking][0]! : null,
      currency: currencies.size === 1 ? labels[0]!.currency : customer.currency,
      labelCostCents: cost,
    },
  });
}
