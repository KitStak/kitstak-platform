/**
 * F-80: replenishment fills the pick faces whose location min / max (product capacity) is
 * below its min, never a pick location without one.
 * F-81: allocation (and so picking) prefers stock in a pick face over bulk storage, and
 * replenishment takes the oldest reserve stock when nothing has an expiry date.
 * F-82: moving the last stock off an LP reports that the LP is now empty.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobTypeSettingsSchema } from '@/lib/domain-types';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import {
  capacityReplenishmentNeeds,
  createReplenishmentJob,
  executeReplenishment,
  replenishmentSources,
} from '@/server/domain/task-handlers/replenishment';
import { transferProduct } from '@/server/repositories/inventory-commands';
import { createWorld, locationRow, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

async function location(code: string, extra: Partial<typeof schema.locations.$inferInsert> = {}) {
  return (
    await w.db
      .insert(schema.locations)
      .values(locationRow(w.warehouseId, code, extra))
      .returning()
  )[0].id;
}

async function stock(
  locationId: string,
  qty: number,
  extra: { lpId?: string; receivedAt?: string; packType?: string } = {},
) {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId,
    qty,
    packType: 'Each',
    ...extra,
  });
}

async function capacity(locationId: string, minQty: number, maxQty: number) {
  await w.db.insert(schema.locationProductCapacity).values({
    locationId,
    clientId: w.clientId,
    productId: w.productId,
    packType: 'Each',
    minQty,
    maxQty,
  });
}

async function replenishmentType(replenishment: Record<string, unknown>): Promise<string> {
  return (
    await w.db
      .insert(schema.jobTypes)
      .values({
        code: 'Dynamic Replenishment',
        description: 'Dyn',
        warehouseId: w.warehouseId,
        operationType: 'Replenishment',
        settings: jobTypeSettingsSchema.parse({ replenishment: { type: 'Dynamic', ...replenishment } }),
      })
      .returning()
  )[0].id;
}

const directPutType = () => replenishmentType({ flow: 'Direct Put' });

/** The product also comes in a Case of 12. */
async function casePack() {
  await w.db.insert(schema.productPackTypes).values({
    productId: w.productId,
    packType: 'Case',
    kind: 'Hierarchical',
    childQty: 12,
    uomQty: 12,
  });
}

const tasksOf = async (jobId: string | null) =>
  jobId ? await w.db.select().from(schema.tasks).where(eq(schema.tasks.jobId, jobId)) : [];

describe('F-80 replenishment targets the pick face with a min / max', () => {
  it('fills P01 (5 to 20) and leaves P02 (no capacity) alone', async () => {
    // P02 comes first on the walking path and already holds the SKU, which is what the old
    // product-level target picked as the pick face.
    const p02 = await location('P02', { areaType: 'Picking', replenishmentType: 'Target' });
    const p01 = await location('P01', { areaType: 'Picking', replenishmentType: 'Target' });
    await capacity(p01, 5, 20);
    await w.db
      .insert(schema.productReplenishmentLevels)
      .values({ productId: w.productId, warehouseId: w.warehouseId, minLevel: 5, maxLevel: 20 });
    await stock(w.loc.storageA, 100);
    await stock(p02, 3);

    const res = await createReplenishmentJob(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      jobTypeId: await directPutType(),
    });
    const tasks = await tasksOf(res.jobId);
    expect(tasks.map((t) => t.targetLocationId)).toEqual([p01]);
    expect(tasks[0]).toMatchObject({ sourceLocationId: w.loc.storageA, plannedQty: 20 });
  });

  it('creates nothing while the pick face is at or above its min', async () => {
    const p01 = await location('P01', { areaType: 'Picking', replenishmentType: 'Target' });
    await capacity(p01, 5, 20);
    await w.db
      .insert(schema.productReplenishmentLevels)
      .values({ productId: w.productId, warehouseId: w.warehouseId, minLevel: 5, maxLevel: 50 });
    await stock(w.loc.storageA, 100);
    await stock(p01, 6);

    const res = await createReplenishmentJob(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      jobTypeId: await directPutType(),
    });
    expect(res).toMatchObject({ jobId: null, taskCount: 0 });
  });

  it('tops up to max minus what is on the face and never plans the same reserve stock twice', async () => {
    const p01 = await location('P01', { areaType: 'Picking' });
    const p03 = await location('P03', { areaType: 'Picking' });
    await capacity(p01, 5, 20);
    await capacity(p03, 5, 20);
    await stock(w.loc.storageA, 25);
    await stock(p01, 4);

    const jobTypeId = await directPutType();
    const res = await createReplenishmentJob(w.db, w.ctx, { warehouseId: w.warehouseId, jobTypeId });
    const tasks = await tasksOf(res.jobId);
    const into = (loc: string) =>
      tasks.filter((t) => t.targetLocationId === loc).reduce((s, t) => s + t.plannedQty, 0);
    expect(into(p01)).toBe(16);
    expect(into(p03)).toBe(9);
    expect(tasks.reduce((s, t) => s + t.plannedQty, 0)).toBe(25);

    // A second run counts the open tasks: nothing more is needed for P01.
    const again = await createReplenishmentJob(w.db, w.ctx, { warehouseId: w.warehouseId, jobTypeId });
    expect((await tasksOf(again.jobId)).filter((t) => t.targetLocationId === p01)).toEqual([]);
  });
});

describe('F-80 open replenishment tasks count in units', () => {
  const needFor = async (face: string) =>
    (await capacityReplenishmentNeeds(w.db, w.warehouseId)).needs.find((n) => n.locationId === face)
      ?.toReplenish;

  it('counts a task from a Case bucket in units, not Cases', async () => {
    await casePack();
    const p01 = await location('P01', { areaType: 'Picking', replenishmentType: 'Target' });
    await capacity(p01, 50, 60);
    await stock(w.loc.storageA, 24, { packType: 'Case' });

    const res = await createReplenishmentJob(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      jobTypeId: await directPutType(),
    });
    expect(await tasksOf(res.jobId)).toMatchObject([{ packType: 'Case', plannedQty: 24 }]);
    // 24 units are on the way, so the face still needs 36 to reach its max of 60.
    expect(await needFor(p01)).toBe(36);
  });

  it('counts a put-phase task in units', async () => {
    await casePack();
    const p01 = await location('P01', { areaType: 'Picking', replenishmentType: 'Target' });
    await capacity(p01, 50, 60);
    await stock(w.loc.storageA, 24, { packType: 'Case' });

    const res = await createReplenishmentJob(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      jobTypeId: await replenishmentType({ flow: 'Pick & Put' }),
    });
    const [pick] = await tasksOf(res.jobId);
    await executeReplenishment(w.db, w.ctx, pick!, { targetLocationId: w.loc.pick });
    const open = (await tasksOf(res.jobId)).filter((t) => t.status === 'Pending');
    expect(open).toMatchObject([
      { replenishmentPhase: 'Replenishment Put Phase', packType: 'Case', plannedQty: 24 },
    ]);
    expect(await needFor(p01)).toBe(36);
  });

  it('still counts a pack-converted pick task in its higher pack', async () => {
    await casePack();
    const p01 = await location('P01', { areaType: 'Picking', replenishmentType: 'Target' });
    await capacity(p01, 50, 60);
    await stock(w.loc.storageA, 24);

    const res = await createReplenishmentJob(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      jobTypeId: await replenishmentType({ flow: 'Direct Put', allowHigherPackTypeConversion: true }),
    });
    expect(await tasksOf(res.jobId)).toMatchObject([{ packType: 'Case', toPackType: 'Each', plannedQty: 2 }]);
    expect(await needFor(p01)).toBe(36);
  });
});

describe('F-81 picking prefers the stocked pick face', () => {
  it('allocates from the refilled pick face before older bulk stock', async () => {
    await stock(w.loc.storageA, 10, { receivedAt: '2026-01-05T12:00:00.000Z' });
    await stock(w.loc.storageB, 5, { receivedAt: '2026-06-05T12:00:00.000Z' });
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 3 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });

    const allocs = await w.db
      .select({ locationId: schema.inventory.locationId, qty: schema.inventoryAllocations.qty })
      .from(schema.inventoryAllocations)
      .innerJoin(schema.inventory, eq(schema.inventory.id, schema.inventoryAllocations.inventoryId))
      .where(eq(schema.inventoryAllocations.orderId, order.id));
    expect(allocs).toEqual([{ locationId: w.loc.storageB, qty: 3 }]);
  });

  it('still allocates FEFO first when the bulk stock expires sooner', async () => {
    await w.db.update(schema.products).set({ trackExpiry: true }).where(eq(schema.products.id, w.productId));
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 10,
      packType: 'Each',
      expiryDate: '2027-01-31',
    });
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageB,
      qty: 5,
      packType: 'Each',
      expiryDate: '2027-12-31',
    });
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 3 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [order.id], warehouseId: w.warehouseId });
    const [alloc] = await w.db
      .select({ locationId: schema.inventory.locationId })
      .from(schema.inventoryAllocations)
      .innerJoin(schema.inventory, eq(schema.inventory.id, schema.inventoryAllocations.inventoryId))
      .where(eq(schema.inventoryAllocations.orderId, order.id));
    expect(alloc?.locationId).toBe(w.loc.storageA);
  });

  it('replenishes from the oldest reserve stock when nothing has an expiry date (FEFO)', async () => {
    const older = await location('B-09-01', { areaType: 'Storage' });
    await stock(w.loc.storageA, 10, { receivedAt: '2026-06-05T12:00:00.000Z' });
    await stock(older, 10, { receivedAt: '2026-01-05T12:00:00.000Z' });
    const sources = await replenishmentSources(w.db, w.warehouseId, w.productId, 'FEFO');
    expect(sources.map((s) => s.locationId)).toEqual([older, w.loc.storageA]);
  });
});

describe('F-82 moving stock off an LP', () => {
  async function lp(number: string, locationId: string): Promise<string> {
    const type = (
      await w.db
        .insert(schema.lpTypes)
        .values({ warehouseId: w.warehouseId, code: `T${number}`, numberPrefix: 'LP', numberLength: 6 })
        .returning()
    )[0].id;
    return (
      await w.db
        .insert(schema.licensePlates)
        .values({ number, warehouseId: w.warehouseId, lpTypeId: type, locationId })
        .returning()
    )[0].id;
  }
  const bucketOn = async (lpId: string) =>
    (await w.db.select().from(schema.inventory).where(eq(schema.inventory.lpId, lpId)))[0]!;

  it('says which LP the move left empty', async () => {
    const lpId = await lp('LP000001', w.loc.storageA);
    await stock(w.loc.storageA, 10, { lpId });
    const b = await bucketOn(lpId);
    const res = await transferProduct(w.db, w.ctx, {
      inventoryId: b.id,
      qty: 10,
      target: { kind: 'location', id: w.loc.storageB },
      version: b.version,
    });
    expect(res.emptiedLps).toEqual(['LP000001']);
    const row = (await w.db.select().from(schema.licensePlates).where(eq(schema.licensePlates.id, lpId)))[0];
    expect(row).toMatchObject({ status: 'Empty', locationId: w.loc.storageA });
  });

  it('reports nothing while the LP still holds stock', async () => {
    const lpId = await lp('LP000002', w.loc.storageA);
    await stock(w.loc.storageA, 10, { lpId });
    const b = await bucketOn(lpId);
    const res = await transferProduct(w.db, w.ctx, {
      inventoryId: b.id,
      qty: 4,
      target: { kind: 'location', id: w.loc.storageB },
      version: b.version,
    });
    expect(res.emptiedLps).toEqual([]);
  });
});
