/**
 * F-84: a finished re-pick (resolution) job clears the order's pick short flag on its own, with
 * the same side effects as Shipment orders > Resolve pick short (status Resolved, version bump,
 * change log entry), and resolves the short on its picking tasks too. It stays Open while any
 * short quantity is still unpicked.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { execute } from '@/server/domain/tasks';
import { resolvePickShort } from '@/server/repositories/orders-commands';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

const stock = async (qty: number, locationId: string) =>
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId,
    qty,
  });
const orderRow = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0];
const picksOf = async (jobId: string) =>
  await w.db
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.jobId, jobId), eq(schema.tasks.taskType, 'Picking')));
const openShortTasks = async (orderId: string) =>
  await w.db
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.orderId, orderId), eq(schema.tasks.pickShortStatus, 'Open')));
const shortLog = async (orderId: string) =>
  await w.db
    .select()
    .from(schema.changeLog)
    .where(
      and(
        eq(schema.changeLog.entityType, 'shipment_order'),
        eq(schema.changeLog.entityId, orderId),
        eq(schema.changeLog.field, 'pickShortStatus'),
      ),
    );

/**
 * One order of `qty` units allocated from A; picking `picked` leaves the rest short. `freeAtB`
 * units arrive at B after allocation, for the resolution job to re-pick.
 */
async function shortPick(qty: number, picked: number, freeAtB: number, createResolutionJob = true) {
  await stock(qty, w.loc.storageA);
  const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: qty }]));
  await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [order.id], jobTypeId: w.jobTypeId });
  if (freeAtB > 0) await stock(freeAtB, w.loc.storageB);
  const [res] = await execute(w.db, w.ctx, {
    taskIds: (await picksOf(jobId)).map((t) => t.id),
    targetLocationId: w.loc.pick,
    qty: picked,
    createResolutionJob,
  });
  return { orderId: order.id, jobId, resolutionJobId: res?.resolutionJobId ?? null };
}

describe('F-84 pick short clears when the re-pick job completes', () => {
  it('resolves the flag when the resolution job picks every short unit', async () => {
    // B has enough stock for the resolution job to re-pick all 3 missing units.
    const { orderId, jobId, resolutionJobId } = await shortPick(4, 1, 5);
    expect(resolutionJobId).toBeTruthy();
    const before = await orderRow(orderId);
    expect(before?.pickShortStatus).toBe('Open');
    const shortTasks = await openShortTasks(orderId);
    expect(shortTasks.length).toBeGreaterThan(0);
    await execute(w.db, w.ctx, {
      taskIds: (await picksOf(resolutionJobId as string)).map((t) => t.id),
      targetLocationId: w.loc.pick,
    });
    const after = await orderRow(orderId);
    expect(after?.pickShortStatus).toBe('Resolved');
    expect(after?.version).toBeGreaterThan(before?.version ?? 0);
    const log = await shortLog(orderId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ fromValue: 'Open', toValue: 'Resolved' });
    // The short picking task is resolved too, so the job's short filter and printout drop it.
    expect(await openShortTasks(orderId)).toEqual([]);
    const original = (await picksOf(jobId)).find((t) => t.id === shortTasks[0]!.id);
    expect(original?.pickShortStatus).toBe('Resolved');
    // Already resolved: the manual action has nothing left to do.
    const manual = await resolvePickShort(w.db, w.ctx, [orderId]);
    expect(manual.failed[0]?.message).toMatch(/no open pick short/);
  });

  it('keeps the flag Open while the resolution job could not cover the short quantity', async () => {
    // Only 1 of the 3 missing units is free elsewhere: the re-pick leaves 2 still short.
    const { orderId, resolutionJobId } = await shortPick(4, 1, 1);
    expect(resolutionJobId).toBeTruthy();
    await execute(w.db, w.ctx, {
      taskIds: (await picksOf(resolutionJobId as string)).map((t) => t.id),
      targetLocationId: w.loc.pick,
    });
    const job = (
      await w.db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, resolutionJobId as string))
        .limit(1)
    )[0];
    expect(job?.status).toBe('Completed');
    expect((await orderRow(orderId))?.pickShortStatus).toBe('Open');
    expect(await shortLog(orderId)).toHaveLength(0);
    expect((await openShortTasks(orderId)).length).toBeGreaterThan(0);
  });

  it('keeps the flag Open when the re-pick itself comes up short', async () => {
    const { orderId, resolutionJobId } = await shortPick(4, 1, 5);
    const [repick] = await picksOf(resolutionJobId as string);
    await execute(w.db, w.ctx, {
      taskIds: [repick!.id],
      targetLocationId: w.loc.pick,
      qty: repick!.plannedQty - 1,
    });
    expect((await orderRow(orderId))?.pickShortStatus).toBe('Open');
  });

  it('resolves the flag when the last original pick lands after the re-pick job finished', async () => {
    // One line of 6 allocated from two buckets, so it gets two picking tasks (3 at A, 3 at B).
    await stock(3, w.loc.storageA);
    await stock(3, w.loc.storageB);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 6 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
    const {
      jobIds: [jobId],
    } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [order.id], jobTypeId: w.jobTypeId });
    const picks = await picksOf(jobId!);
    expect(picks).toHaveLength(2);
    const atA = picks.find((t) => t.sourceLocationId === w.loc.storageA)!;
    const atB = picks.find((t) => t.sourceLocationId === w.loc.storageB)!;
    // 2 free units arrive at B for the re-pick, then the A pick comes up 2 short.
    await stock(2, w.loc.storageB);
    const [res] = await execute(w.db, w.ctx, {
      taskIds: [atA.id],
      targetLocationId: w.loc.pick,
      qty: 1,
      createResolutionJob: true,
    });
    const resolutionJobId = res?.resolutionJobId as string;
    expect(resolutionJobId).toBeTruthy();
    // The re-pick finishes first; the B pick is still open, so the line is not fully picked yet.
    await execute(w.db, w.ctx, {
      taskIds: (await picksOf(resolutionJobId)).map((t) => t.id),
      targetLocationId: w.loc.pick,
    });
    expect((await orderRow(order.id))?.pickShortStatus).toBe('Open');
    // The last original pick completes the line: the finished re-pick job now clears the short.
    await execute(w.db, w.ctx, { taskIds: [atB.id], targetLocationId: w.loc.pick });
    expect((await orderRow(order.id))?.pickShortStatus).toBe('Resolved');
    expect(await openShortTasks(order.id)).toEqual([]);
    expect(await shortLog(order.id)).toHaveLength(1);
  });

  it('leaves a short without a resolution job for a person to clear', async () => {
    const { orderId, resolutionJobId } = await shortPick(3, 2, 0, false);
    expect(resolutionJobId).toBeNull();
    expect((await orderRow(orderId))?.pickShortStatus).toBe('Open');
  });

  it('Resolve pick short clears the short on the order and its picking tasks', async () => {
    const { orderId } = await shortPick(3, 2, 0, false);
    expect((await openShortTasks(orderId)).length).toBeGreaterThan(0);
    const r = await resolvePickShort(w.db, w.ctx, [orderId]);
    expect(r.failed).toEqual([]);
    expect((await orderRow(orderId))?.pickShortStatus).toBe('Resolved');
    expect(await openShortTasks(orderId)).toEqual([]);
  });
});
