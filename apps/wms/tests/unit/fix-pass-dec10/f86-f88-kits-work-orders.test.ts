/**
 * F-86: an order whose kits a work order is building (Build for SO) is not Ready to Pick before the
 * kits exist, and completing that work order re-runs the order's allocation so it moves on.
 * F-87: the work order "create job" command (`/api/ops/jobs`, work-order mode) returns the job ids.
 * F-88: /work-orders/new and /clients/new open the create flow on their list instead of a 404.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { allocateOrders } from '@/server/domain/allocation';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { revertStrandedAllocations } from '@/server/repositories/orders-commands';
import { shortageOf } from '@/server/repositories/orders';
import { opsJobsSchema, runJobsCommand } from '@/server/repositories/platform-ops';
import { createWorkOrder } from '@/server/repositories/work-orders';
import { cancelWorkOrder, createKit } from '@/server/repositories/work-orders-commands';
import { orderInput } from '../foundation/domain/fixtures';
import { allocatedOf, createKitWorld, stock, woInput, type KitWorld } from '../work-orders-kitting/kit-world';

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
}));

let w: KitWorld;
beforeEach(async () => {
  w = await createKitWorld();
  await stock(w, w.productId, 30);
  await stock(w, w.product2Id, 12);
});
afterEach(() => w.close());

const orderOf = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0];
const kitOrder = async (kits: number) =>
  await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.kitId, quantity: kits }]));
const alloc = async (id: string) =>
  await allocateOrders(w.db, w.ctx, { orderIds: [id], warehouseId: w.warehouseId });
const soWorkOrder = async (orderId: string, qty: number, extra: Record<string, unknown> = {}) =>
  await createWorkOrder(
    w.db,
    w.wctx,
    woInput(w, { buildFor: 'SO', shipmentOrderId: orderId, requestedQty: qty, ...extra }),
  );
const build = async (workOrderId: string, qty: number, locationId: string = w.loc.storageA) =>
  await createKit(w.db, w.wctx, {
    workOrderId,
    qty,
    locationId,
    lpId: null,
    lotNumber: null,
    expiryDate: null,
    productionDate: null,
  });
const exceptionsOf = async (orderId: string) =>
  (
    await w.db
      .select()
      .from(schema.allocationExceptions)
      .where(eq(schema.allocationExceptions.orderId, orderId))
  ).map((e) => e.explanation);

describe('F-86 kits built for a shipment order', () => {
  it('is not Ready to Pick while its work order is still building the kits', async () => {
    // Kits on the shelf from earlier builds: without the hold the order would take them right away.
    await stock(w, w.kitId, 5);
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    const r = await alloc(o.id);
    expect(r.allocated).toEqual([]);
    expect(r.shortage).toEqual([o.id]);
    expect((await orderOf(o.id))?.status).toBe('Shortage');
    expect(await allocatedOf(w, w.kitId)).toBe(0);
    expect(await exceptionsOf(o.id)).toContain(`Waiting for work order ${wo.code} to build the kits`);
    expect((await shortageOf(w.db, { id: o.id, status: 'Shortage' }))?.explanation).toContain(
      `Waiting for work order ${wo.code} to build the kits`,
    );
  });

  it('moves the order on to Ready to Pick when the work order completes', async () => {
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    expect((await alloc(o.id)).shortage).toEqual([o.id]);
    expect((await build(wo.id, 2)).status).toBe('Completed');
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
    expect(await allocatedOf(w, w.kitId)).toBe(2);
    const line = (await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id)))[0];
    expect(line?.allocatedQuantity).toBe(2);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('keeps the kits on the order: the stranded allocation sweep skips it', async () => {
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    await build(wo.id, 2);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
    const later = Date.now() + 16 * 60_000;
    expect(await revertStrandedAllocations(w.db, w.ctx, { now: later })).toEqual([]);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
    expect(await allocatedOf(w, w.kitId)).toBe(2);
    // An order allocated by hand with no work order is still swept.
    const plain = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    expect((await alloc(plain.id)).allocated).toEqual([plain.id]);
    expect(await revertStrandedAllocations(w.db, w.ctx, { now: later })).toEqual([plain.code]);
  });

  it('a back order takes the work order with the kit line it moves', async () => {
    // The order type creates back orders: allocation keeps the plain line and moves the kit line
    // the work order is building to <code>-BO1.
    const type = (
      await w.db
        .insert(schema.lookupValues)
        .values({ type: 'so_type', name: 'Back orders', meta: { flags: { createBackOrder: true } } })
        .returning()
    )[0]!;
    const o = await createOrder(
      w.db,
      w.ctx,
      orderInput(w, [
        { productId: w.kitId, quantity: 2 },
        { productId: w.productId, quantity: 1 },
      ]),
    );
    await w.db
      .update(schema.shipmentOrders)
      .set({ orderTypeId: type.id })
      .where(eq(schema.shipmentOrders.id, o.id));
    const wo = await soWorkOrder(o.id, 2);
    expect((await alloc(o.id)).allocated).toEqual([o.id]);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
    const bo = (
      await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.masterOrderId, o.id))
    )[0]!;
    expect(bo.code).toBe(`${o.code}-BO1`);
    const woRow = async () =>
      (await w.db.select().from(schema.workOrders).where(eq(schema.workOrders.id, wo.id)).limit(1))[0];
    expect((await woRow())?.shipmentOrderId).toBe(bo.id);
    // The back order still waits for the kits, then finishing the build allocates it.
    expect((await alloc(bo.id)).shortage).toEqual([bo.id]);
    expect(await exceptionsOf(bo.id)).toContain(`Waiting for work order ${wo.code} to build the kits`);
    expect((await build(wo.id, 2)).status).toBe('Completed');
    expect((await orderOf(bo.id))?.status).toBe('Ready to Pick');
    expect(await allocatedOf(w, w.kitId)).toBe(2);
    const boLine = (
      await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, bo.id))
    )[0];
    expect(boLine?.allocatedQuantity).toBe(2);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('allocates an Open order (never allocated) once its kits are built', async () => {
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    await build(wo.id, 2);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
  });

  it('waits for the last kit of a partial build', async () => {
    const o = await kitOrder(3);
    const wo = await soWorkOrder(o.id, 3);
    expect((await build(wo.id, 1)).status).toBe('Open');
    expect((await orderOf(o.id))?.status).toBe('Open');
    expect((await alloc(o.id)).shortage).toEqual([o.id]);
    await build(wo.id, 2);
    expect((await orderOf(o.id))?.status).toBe('Ready to Pick');
  });

  it('keeps the build when the kits land where they cannot be allocated yet', async () => {
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    // KIT-01 prevents allocation: the kits need putaway first, so the order stays short.
    expect((await build(wo.id, 2, w.kittingLocId)).status).toBe('Completed');
    expect((await orderOf(o.id))?.status).toBe('Shortage');
    expect(await allocatedOf(w, w.kitId)).toBe(0);
  });

  it('a cancelled work order no longer holds the order back', async () => {
    await stock(w, w.kitId, 5);
    const o = await kitOrder(2);
    const wo = await soWorkOrder(o.id, 2);
    expect((await alloc(o.id)).shortage).toEqual([o.id]);
    await cancelWorkOrder(w.db, w.wctx, wo.id);
    expect((await alloc(o.id)).allocated).toEqual([o.id]);
  });

  it('a work order built for stock does not hold orders back', async () => {
    await stock(w, w.kitId, 5);
    const o = await kitOrder(2);
    await createWorkOrder(w.db, w.wctx, woInput(w, { requestedQty: 2 }));
    expect((await alloc(o.id)).allocated).toEqual([o.id]);
  });
});

describe('F-87 work order job command returns its job ids', () => {
  const auth = {
    permissions: new Set(['inventory.work_orders.picking_job_operations']),
  } as unknown as AuthContext;
  const picking = (code: string, qty: number) =>
    woInput(w, { code, type: 'Work Order with Picking', components: [], requestedQty: qty });

  it('lists the job each work order got (the create job modal body)', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, picking('WO-JOB-1', 2));
    const res = await runJobsCommand(
      w.db,
      auth,
      w.wctx,
      opsJobsSchema.parse({
        operation: 'work-order',
        mode: 'create',
        ids: [wo.id],
        jobTypeId: w.woJobTypeId,
      }),
    );
    const after = (
      await w.db.select().from(schema.workOrders).where(eq(schema.workOrders.id, wo.id)).limit(1)
    )[0];
    expect(after?.jobId).toBeTruthy();
    expect(res.succeeded).toEqual([wo.id]);
    expect(res.jobIds).toEqual([after?.jobId]);
  });

  it('reports a short work order as failed, with no job', async () => {
    const ok = await createWorkOrder(w.db, w.wctx, picking('WO-JOB-2', 1));
    const short = await createWorkOrder(w.db, w.wctx, picking('WO-JOB-3', 100));
    const res = await runJobsCommand(
      w.db,
      auth,
      w.wctx,
      opsJobsSchema.parse({ mode: 'work-order', workOrderIds: [ok.id, short.id] }),
    );
    expect(res.succeeded).toEqual([ok.id]);
    expect(res.jobIds).toHaveLength(1);
    expect(res.failed).toEqual([
      expect.objectContaining({ id: short.id, message: expect.stringContaining('WO-JOB-3 is short') }),
    ]);
    const shortRow = (
      await w.db.select().from(schema.workOrders).where(eq(schema.workOrders.id, short.id)).limit(1)
    )[0];
    expect(shortRow?.status).toBe('Shortage');
  });
});

describe('F-88 /x/new routes open the create flow on the list', () => {
  it('/work-orders/new opens the work order wizard', async () => {
    const page = await import('@/app/(app)/work-orders/new/page');
    expect(() => page.default()).toThrow('REDIRECT /work-orders?create=1');
  });

  it('/clients/new opens the client wizard', async () => {
    const page = await import('@/app/(app)/clients/new/page');
    expect(() => page.default()).toThrow('REDIRECT /clients?new=1');
  });
});
