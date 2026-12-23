/**
 * WMS publishes the brief's workflow events (EVT-06) in the transaction that makes the change, so
 * an event exists only when the change committed (EVT-02, decision D6).
 *
 * - The contract is checked before the insert. A record that does not fit it (an old client id
 *   that is not a Core customer, for example) publishes nothing and the change still commits: the
 *   consumers' timed pulls stay as the net. Only the outbox insert itself fails closed.
 * - A warehouse that belongs to no organization, or a standalone install without the platform's
 *   event tables, publishes nothing.
 * - A delivery is written only for the live destinations the organization has (D5).
 */
import { listRecordLinks } from '@kitstak/db/record-links';
import { publishFact } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { dbGet } from '@/server/db/sql';
import type { DomainCtx, Tx } from '@/server/domain/types';
import { bridgeDb } from '@/server/ledger/bill-changes';
import { log } from '@/server/log';
import { orgIdForDb } from '@/server/tenancy/registry';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
};

/** The organization to publish for, or null when this warehouse has nowhere to publish. */
async function eventOrg(tx: Tx): Promise<string | null> {
  const platform = await dbGet<{ ok: boolean }>(
    tx,
    sql`SELECT to_regclass('core.event_outbox') IS NOT NULL AND to_regclass('core.entitlements') IS NOT NULL AS ok`,
  );
  return platform?.ok ? await orgIdForDb(tx) : null;
}

export interface ShippedOrder {
  readonly id: string;
  readonly clientId: string;
  /** The order's row version after the ship update. */
  readonly version: number;
  readonly shippedAt: Date;
  readonly units: number;
  readonly carrier: string | null;
  readonly tracking: string | null;
  /** Carrier label charges in the label currency's major unit; empty when it shipped without a label. */
  readonly labelCosts: readonly number[];
  readonly currency: string | null;
}

/** `shipment.confirmed.v1`: one per order, when Ship moves it to Shipped or Partially Shipped. */
export async function publishShipmentConfirmed(tx: Tx, ctx: DomainCtx, order: ShippedOrder): Promise<void> {
  const orgId = await eventOrg(tx);
  if (!orgId) return;
  const cents = order.labelCosts.length
    ? Math.round(order.labelCosts.reduce((sum, cost) => sum + cost, 0) * 100)
    : null;
  const result = await publishFact(bridgeDb(tx), orgId, 'shipment.confirmed.v1', {
    actorId: ctx.userId && UUID.test(ctx.userId) ? ctx.userId : null,
    entityId: order.id,
    entityVersion: order.version,
    payload: {
      shipmentOrderId: order.id,
      customerId: order.clientId,
      shippedAt: order.shippedAt.toISOString(),
      carrier: text(order.carrier),
      tracking: text(order.tracking),
      units: order.units,
      labelCostCents: cents === null ? null : String(cents),
      currency: order.currency ?? 'USD',
    },
  });
  if (result === 'invalid')
    log.warn('workflow.event_skipped', { kind: 'shipment.confirmed.v1', entityId: order.id });
}

export interface ReleasedWorkOrder {
  readonly id: string;
  readonly code: string;
  readonly clientId: string;
  readonly kitProductId: string;
  /** Kits still to build when it was released. */
  readonly quantity: number;
  readonly warehouseId: string;
  /** The work order's row version after the status update. */
  readonly version: number;
  readonly dueOn: string | null;
}

/**
 * `work_order.released.v1`: when allocation moves a work order with picking to In Process, the
 * point its components are reserved and its picking job exists. A work order sent back to Open by
 * Cancel Picking and allocated again publishes the next version.
 */
export async function publishWorkOrderReleased(tx: Tx, ctx: DomainCtx, wo: ReleasedWorkOrder): Promise<void> {
  const orgId = await eventOrg(tx);
  if (!orgId) return;
  const links = await listRecordLinks(
    bridgeDb(tx),
    orgId,
    { type: 'wms_work_order', id: wo.id },
    { otherType: 'pm_build' },
  );
  const build = links
    .map((link) => (link.from.type === 'pm_build' ? link.from.id : link.to.id))
    .find((id) => UUID.test(id));
  const due = wo.dueOn?.slice(0, 10) ?? null;
  const result = await publishFact(bridgeDb(tx), orgId, 'work_order.released.v1', {
    actorId: ctx.userId && UUID.test(ctx.userId) ? ctx.userId : null,
    entityId: wo.id,
    entityVersion: wo.version,
    payload: {
      workOrderId: wo.id,
      code: wo.code,
      buildId: build ?? null,
      customerId: wo.clientId,
      kitItemId: wo.kitProductId,
      quantity: wo.quantity,
      warehouseId: wo.warehouseId,
      dueOn: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
    },
  });
  if (result === 'invalid')
    log.warn('workflow.event_skipped', { kind: 'work_order.released.v1', entityId: wo.id });
}

export interface ReceivedPurchaseOrder {
  readonly id: string;
  readonly clientId: string;
  /** The purchase order's row version after the receipt settled its status. */
  readonly version: number;
  /** The receipt rows this receive wrote, in order. The first one names the event. */
  readonly receiptIds: readonly string[];
  /** The purchase order lines this receive touched, as they stand after it. */
  readonly lines: readonly {
    readonly productId: string;
    readonly ordered: number;
    readonly received: number;
    readonly damaged: number;
  }[];
}

/**
 * `inventory.received.v1`: one per receive of a purchase order. The warehouse has no receipt
 * header, so the first receipt row of the receive names the event. Each line carries the purchase
 * order line as it stands after this receive (ordered, received so far, damaged so far), which is
 * what a consumer compares to find a short, over or damaged receipt.
 */
export async function publishInventoryReceived(
  tx: Tx,
  ctx: DomainCtx,
  receive: ReceivedPurchaseOrder,
): Promise<void> {
  const receiptId = receive.receiptIds[0];
  if (!receiptId || receive.lines.length === 0) return;
  const orgId = await eventOrg(tx);
  if (!orgId) return;
  const whole = (value: number) => Math.max(0, Math.round(value));
  const result = await publishFact(bridgeDb(tx), orgId, 'inventory.received.v1', {
    actorId: ctx.userId && UUID.test(ctx.userId) ? ctx.userId : null,
    entityId: receiptId,
    entityVersion: receive.version,
    payload: {
      receiptId,
      purchaseOrderId: receive.id,
      customerId: receive.clientId,
      lines: receive.lines.map((line) => ({
        itemId: line.productId,
        expected: whole(line.ordered),
        received: whole(line.received),
        damaged: whole(line.damaged),
      })),
      receivedAt: new Date().toISOString(),
    },
  });
  if (result === 'invalid')
    log.warn('workflow.event_skipped', { kind: 'inventory.received.v1', entityId: receiptId });
}
