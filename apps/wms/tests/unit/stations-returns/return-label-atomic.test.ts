/**
 * DB-05: buying and voiding an RMA return label is one database transaction. The shipment
 * rows, the order's return tracking and the RMA link commit together or not at all, and an
 * RMA left pointing at an already voided label can still be cleared.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { createOrder } from '@/server/domain/orders';
import { createLabel, shipOrders, voidLabel } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { attachReturnLabel, voidReturnLabel, type ScopedCtx } from '@/server/repositories/returns';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

/** Makes the RMA part of the label transaction fail (its change-log write) while set. */
const fault = vi.hoisted(() => ({ rma: false }));
vi.mock('@/server/domain/change-log', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/domain/change-log')>();
  return {
    ...actual,
    recordUpdate: (async (tx, ctx, entry) => {
      if (fault.rma && entry.entityType === 'return_order') throw new Error('injected RMA failure');
      return await actual.recordUpdate(tx, ctx, entry);
    }) as typeof actual.recordUpdate,
  };
});

let w: World;
const previousFilesDir = process.env.KITSTAK_FILES_DIR;
beforeEach(async () => {
  fault.rma = false;
  w = await createWorld();
  process.env.KITSTAK_FILES_DIR = w.filesRoot;
});
afterEach(async () => {
  fault.rma = false;
  await w.close();
  process.env.KITSTAK_FILES_DIR = previousFilesDir;
});

const pkg = { weightOz: 20, length: 10, width: 8, height: 4 };
const ctx = (): ScopedCtx => ({
  ...w.ctx,
  scope: { warehouseIds: [w.warehouseId], clientIds: [w.clientId, w.otherClientId] },
});

/** A shipped order with a Pending RMA that has no return label yet. */
async function shippedOrderWithRma(): Promise<{ orderId: string; rmaId: string }> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 5,
  });
  const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 2 }]));
  await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
  const tasks = await w.db.select().from(schema.tasks).where(eq(schema.tasks.jobId, jobId));
  await execute(w.db, w.ctx, {
    taskIds: tasks.filter((t) => t.taskType === 'Picking').map((t) => t.id),
    targetLocationId: w.loc.pick,
  });
  await execute(w.db, w.ctx, {
    taskIds: tasks.filter((t) => t.taskType === 'Packing').map((t) => t.id),
    targetLocationId: w.loc.pack,
  });
  await createLabel(
    w.db,
    w.ctx,
    {
      orderId: o.id,
      carrierConnectionId: w.carrierConnectionId,
      carrierServiceId: w.serviceIds.ground,
      packages: [pkg],
    },
    { files: w.files },
  );
  expect((await shipOrders(w.db, w.ctx, { orderIds: [o.id] })).succeeded).toEqual([o.id]);
  const ro = (
    await w.db
      .insert(schema.returnOrders)
      .values({
        rmaCode: 'RMA-ATOMIC',
        shipmentOrderId: o.id,
        warehouseId: w.warehouseId,
        clientId: w.clientId,
      })
      .returning()
  )[0];
  return { orderId: o.id, rmaId: ro.id };
}

const returnLabels = async (orderId: string) =>
  await w.db
    .select()
    .from(schema.shipments)
    .where(and(eq(schema.shipments.orderId, orderId), eq(schema.shipments.labelType, 'Return Label')));
const order = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0];
const rma = async (id: string) =>
  (await w.db.select().from(schema.returnOrders).where(eq(schema.returnOrders.id, id)).limit(1))[0];
const label = () => ({
  carrierConnectionId: w.carrierConnectionId,
  carrierServiceId: w.serviceIds.priority,
  package: pkg,
});

describe('RMA return label is atomic (DB-05)', () => {
  it('attach: a failing RMA link leaves no shipment row and no order return tracking', async () => {
    const { orderId, rmaId } = await shippedOrderWithRma();
    const before = await order(orderId);
    fault.rma = true;
    await expect(attachReturnLabel(w.db, ctx(), rmaId, label())).rejects.toThrow(/injected RMA failure/);
    expect(await returnLabels(orderId)).toEqual([]);
    const after = await order(orderId);
    expect(after.returnTrackingNumbers ?? []).toEqual(before.returnTrackingNumbers ?? []);
    expect(after.returnShippingCost).toBe(before.returnShippingCost);
    expect(await rma(rmaId)).toMatchObject({ trackingNumber: null, returnLabelShipmentId: null, version: 1 });

    // The retry is the first label the database knows: one shipment, linked to the RMA.
    fault.rma = false;
    const res = await attachReturnLabel(w.db, ctx(), rmaId, label());
    const rows = await returnLabels(orderId);
    expect(rows.map((s) => [s.trackingNumber, s.labelStatus])).toEqual([[res.trackingNumber, 'Active']]);
    expect((await order(orderId)).returnTrackingNumbers).toEqual([res.trackingNumber]);
    expect(await rma(rmaId)).toMatchObject({
      trackingNumber: res.trackingNumber,
      returnLabelShipmentId: rows[0].id,
      version: 2,
    });
  });

  it('void: a failing RMA clear leaves the label Active and still linked, and a retry works', async () => {
    const { orderId, rmaId } = await shippedOrderWithRma();
    const res = await attachReturnLabel(w.db, ctx(), rmaId, label());
    const shipmentId = (await rma(rmaId)).returnLabelShipmentId as string;
    fault.rma = true;
    await expect(voidReturnLabel(w.db, ctx(), rmaId)).rejects.toThrow(/injected RMA failure/);
    expect((await returnLabels(orderId)).map((s) => [s.id, s.labelStatus, s.voidedAt])).toEqual([
      [shipmentId, 'Active', null],
    ]);
    expect((await order(orderId)).returnTrackingNumbers).toEqual([res.trackingNumber]);
    expect(await rma(rmaId)).toMatchObject({
      trackingNumber: res.trackingNumber,
      returnLabelShipmentId: shipmentId,
    });

    fault.rma = false;
    expect(await voidReturnLabel(w.db, ctx(), rmaId)).toEqual({ voided: 1 });
    expect((await returnLabels(orderId)).map((s) => s.labelStatus)).toEqual(['Voided']);
    expect((await order(orderId)).returnTrackingNumbers).toEqual([]);
    expect(await rma(rmaId)).toMatchObject({ trackingNumber: null, returnLabelShipmentId: null });
  });

  it('void: an RMA stuck on an already voided label is cleared without calling the carrier', async () => {
    const { orderId, rmaId } = await shippedOrderWithRma();
    await attachReturnLabel(w.db, ctx(), rmaId, label());
    const shipmentId = (await rma(rmaId)).returnLabelShipmentId as string;
    // The state a half-finished void left behind: label voided, RMA still pointing at it.
    expect(await voidLabel(w.db, w.ctx, { shipmentId })).toEqual({ voided: 1 });
    expect((await rma(rmaId)).returnLabelShipmentId).toBe(shipmentId);
    const carrierCalls = async () =>
      (await w.db.select().from(schema.carrierCallLogs)).filter((l) => l.step === 'VoidLabel').length;
    const callsBefore = await carrierCalls();

    expect(await voidReturnLabel(w.db, ctx(), rmaId)).toEqual({ voided: 0 });
    expect(await carrierCalls()).toBe(callsBefore);
    expect(await rma(rmaId)).toMatchObject({ trackingNumber: null, returnLabelShipmentId: null });
    expect((await returnLabels(orderId)).map((s) => s.labelStatus)).toEqual(['Voided']);
    await expect(voidReturnLabel(w.db, ctx(), rmaId)).rejects.toThrow(/no return label to void/);
  });
});
