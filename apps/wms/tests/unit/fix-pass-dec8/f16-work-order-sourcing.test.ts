/**
 * F-16 / F-74: work order components come from storage and reserve before pick faces, locations
 * holding stock allocated to open orders come last, and allocated units are never taken. The job
 * type's allocation rule (for example "fewest lots") ranks stock within those tiers, for picking
 * and for Create Kit consumption. Auto-assign all sources (wizard) uses the same order.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OrderByClause } from '@/lib/domain-types';
import { planSources } from '@/lib/grid-defs/work-orders/source-suggest';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { listStockBucketsFor } from '@/server/repositories/kits';
import { createWorkOrder } from '@/server/repositories/work-orders';
import { allocateWorkOrderWith } from '@/server/repositories/work-orders-commands';
import { locationRow, orderInput } from '../foundation/domain/fixtures';
import { createKitWorld, stock, woInput, type KitWorld } from '../work-orders-kitting/kit-world';

let w: KitWorld;

const mkLoc = async (code: string, extra: Partial<typeof schema.locations.$inferInsert> = {}) =>
  (
    await w.db
      .insert(schema.locations)
      .values(locationRow(w.warehouseId, code, extra))
      .returning()
  )[0].id;

const lot = async (locationId: string, lotNumber: string, expiryDate: string, qty: number) =>
  (
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId,
      qty,
      lotNumber,
      expiryDate,
    })
  ).bucket;

/** 30 kits with picking: 60 x MLT-WIDGET-01 and 30 x MLT-GADGET-02. */
const pickingWo = async () =>
  await createWorkOrder(
    w.db,
    w.wctx,
    woInput(w, {
      code: 'WO4',
      type: 'Work Order with Picking',
      requestedQty: 30,
      components: [{ componentProductId: w.productId }, { componentProductId: w.product2Id }],
    }),
  );

/** Widget picking tasks: [lot, qty] in task order. */
async function widgetPicks(woId: string): Promise<[string | null, number][]> {
  const rows = await w.db
    .select()
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.workOrderId, woId),
        eq(schema.tasks.taskType, 'Picking'),
        eq(schema.tasks.productId, w.productId),
      ),
    )
    .orderBy(schema.tasks.sequence);
  return rows.map((t) => [t.lotNumber, t.plannedQty]);
}

async function useFewestLots(): Promise<void> {
  const orderBy: OrderByClause[] = [{ field: 'freeInventory', dir: 'desc' }];
  const algo = (
    await w.db
      .insert(schema.algorithms)
      .values({ name: 'DUDE fewest lots', warehouseId: w.warehouseId, kind: 'Allocation' })
      .returning()
  )[0];
  await w.db.insert(schema.algorithmRules).values({
    algorithmId: algo.id,
    sequence: 1,
    name: 'Fewest lots',
    conditions: [],
    inventoryConditions: [],
    orderBy,
  });
  await w.db
    .update(schema.jobTypes)
    .set({ allocationAlgorithmId: algo.id })
    .where(eq(schema.jobTypes.id, w.woJobTypeId));
}

let face1: string;
let face2: string;
let reserve: string;

beforeEach(async () => {
  w = await createKitWorld();
  face1 = await mkLoc('1002', { type: 'Picking', areaType: 'Picking' });
  face2 = await mkLoc('1010', { type: 'Picking', areaType: 'Picking' });
  reserve = await mkLoc('R-01', { type: 'Reserve', areaType: 'Storage' });
  await stock(w, w.product2Id, 50, reserve);
});
afterEach(() => w.close());

describe('F-16 work order sourcing leaves pick faces to open orders', () => {
  it('FEFO picking takes reserve stock before an earlier expiring pick face', async () => {
    await lot(face1, 'FACE', '2027-01-31', 100);
    await lot(reserve, 'RESERVE', '2027-06-30', 100);
    const wo = await pickingWo();
    const res = await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(res.status).toBe('In Process');
    expect(await widgetPicks(wo.id)).toEqual([['RESERVE', 60]]);
  });

  it('uses pick faces only for what storage cannot cover, and never allocated units', async () => {
    await lot(reserve, 'RESERVE', '2027-06-30', 20);
    const faceBucket = await lot(face1, 'FACE', '2027-01-31', 100);
    // An open order holds 50 of the pick face.
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 50 }]));
    const r = await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
    expect(r.allocated).toEqual([order.id]);
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([
      ['RESERVE', 20],
      ['FACE', 40],
    ]);
    const after = (
      await w.db.select().from(schema.inventory).where(eq(schema.inventory.id, faceBucket.id))
    )[0];
    expect(after.allocated).toBe(90);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('a pick face holding stock for open orders comes after other pick faces', async () => {
    await lot(face1, 'HELD', '2027-01-31', 100);
    await lot(face2, 'FREE-FACE', '2027-12-31', 100);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 10 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
    const held = await w.db
      .select()
      .from(schema.inventory)
      .where(and(eq(schema.inventory.productId, w.productId), eq(schema.inventory.allocated, 10)));
    expect(held.map((b) => b.locationId)).toEqual([face1]);
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([['FREE-FACE', 60]]);
  });
});

describe('F-74 the job type rule ranks stock within the storage-first tiers', () => {
  it('fewest lots takes the one reserve lot that covers the need, not a bigger pick face lot', async () => {
    await useFewestLots();
    await lot(reserve, 'R-SMALL', '2027-01-31', 8);
    await lot(reserve, 'R-BIG', '2027-12-31', 80);
    await lot(face1, 'FACE', '2027-06-30', 500);
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([['R-BIG', 60]]);
  });
});

describe('F-16 Auto-assign all sources', () => {
  it('marks pick faces, order stock and blocked locations, and suggests storage first', async () => {
    await lot(face1, 'FACE', '2027-01-31', 100);
    await lot(reserve, 'RESERVE', '2027-06-30', 100);
    const tote = w.loc.pick; // prevent allocation
    await lot(tote, 'TOTE', '2026-12-31', 100);
    const all = await listStockBucketsFor(w.db, w.scope, {
      productIds: [w.productId],
      warehouseId: w.warehouseId,
      clientId: w.clientId,
    });
    const rows = all[w.productId];
    const byLot = (l: string) => rows.find((b) => b.lotNumber === l);
    expect(byLot('FACE')).toMatchObject({ pickFace: true, heldForOrders: false, blocked: false });
    expect(byLot('RESERVE')).toMatchObject({ pickFace: false, blocked: false });
    expect(byLot('TOTE')).toMatchObject({ blocked: true });
    const plan = planSources(rows, 60);
    expect(plan.lines.map((l) => [l.bucket.lotNumber, l.qty])).toEqual([['RESERVE', 60]]);
    // Storage short: storage first, then the pick face.
    expect(planSources(rows, 150).lines.map((l) => [l.bucket.lotNumber, l.qty])).toEqual([
      ['RESERVE', 100],
      ['FACE', 50],
    ]);
  });

  it('flags a location that holds stock for an open order', async () => {
    await lot(face1, 'FACE', '2027-01-31', 100);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 10 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
    const rows = (
      await listStockBucketsFor(w.db, w.scope, {
        productIds: [w.productId],
        warehouseId: w.warehouseId,
        clientId: w.clientId,
      })
    )[w.productId];
    expect(rows[0]).toMatchObject({ heldForOrders: true, freeQty: 90 });
  });
});
