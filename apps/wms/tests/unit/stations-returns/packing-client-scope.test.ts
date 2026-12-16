import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Scope } from '@/server/auth/scope';
import * as schema from '@/server/db/schema';
import {
  hospitalWarehouses,
  listHospitals,
  moveBackFromHospital,
} from '@/server/repositories/packing-hospitals';
import { packingKpis } from '@/server/repositories/packing-scan';
import { createWorld, type World } from '../foundation/domain/fixtures';
import { hospitalOf } from './hospital-fixture';

let w: World;
const now = new Date('2026-04-18T12:00:00Z');
const at = now.toISOString();
const scope = (clientIds: Scope['clientIds']): Scope => ({ warehouseIds: [w.warehouseId], clientIds });
const kpis = (clients: Scope['clientIds']) =>
  packingKpis(w.db, scope(clients), w.warehouseId, w.userId, now, w.loc.pack);

beforeEach(async () => {
  w = await createWorld();
  await w.db
    .update(schema.products)
    .set({ clientId: w.otherClientId })
    .where(eq(schema.products.id, w.product2Id));
});
afterEach(() => w.close());

async function order(code: string, clientId: string, status: 'Ready to Pack' | 'Shipped', held = false) {
  const [row] = await w.db
    .insert(schema.shipmentOrders)
    .values({
      warehouseId: w.warehouseId,
      clientId,
      code,
      status,
      channel: 'Manual',
      customerName: 'Test',
      customerEmail: 'fixture@example.test',
      shipAddress: '1 Main',
      shipCity: 'Test',
      shipState: 'TN',
      shipZip: '38118',
      totalQuantity: 1,
      totalWeightOz: 1,
      salesPrice: 0,
      orderDate: at,
      packShortStatus: held ? 'Open' : 'None',
      packingWarningTypeId: 'notice',
    })
    .returning();
  return row.id;
}

async function stock(locationId: string, productId: string, clientId: string | null, onHand: number) {
  const [row] = await w.db
    .insert(schema.inventory)
    .values({
      warehouseId: w.warehouseId,
      locationId,
      productId,
      clientId,
      onHand,
      receivedAt: at,
    })
    .returning();
  return row.id;
}

it('counts only assigned clients in personal, team, warning and pack-short totals at one station', async () => {
  const { warehouseId, loc, clientId, otherClientId, userId } = w;
  await w.db
    .insert(schema.jobs)
    .values({ id: 'job', code: 'PACK', warehouseId, jobType: 'Packing', status: 'Started' });
  let taskNo = 0;
  for (const [client, product, units] of [
    [clientId, w.productId, 2],
    [otherClientId, w.product2Id, 7],
  ] as const) {
    const ready = await order('ready-' + units, client, 'Ready to Pack');
    await order('held-' + units, client, 'Ready to Pack', true);
    const inventoryId = await stock(loc.pick, product, client, units);
    await w.db
      .insert(schema.inventoryAllocations)
      .values({ inventoryId, orderId: ready, qty: units, status: 'Picked' });
    const task = {
      jobId: 'job',
      warehouseId,
      clientId: client,
      taskType: 'Packing' as const,
      targetLocationId: loc.pack,
      plannedQty: units,
    };
    await w.db.insert(schema.tasks).values({ ...task, taskNo: ++taskNo, orderId: ready });
    for (const packer of [userId, 'colleague-' + units]) {
      const orderId = await order('shipped-' + taskNo, client, 'Shipped');
      await w.db.insert(schema.tasks).values({
        ...task,
        taskNo: ++taskNo,
        orderId,
        status: 'Completed',
        actualQty: units,
        executedByUserId: packer,
        finishedAt: at,
      });
    }
  }
  for (const [clients, orders, units, packers] of [
    ['all', 2, 9, 3],
    [[clientId], 1, 2, 2],
    [[otherClientId], 1, 7, 2],
    [[], 0, 0, 0],
  ] as const) {
    expect(await kpis(clients)).toMatchObject({
      ordersPackedToday: orders,
      productsPackedToday: units,
      ordersToPack: orders,
      ordersWithWarnings: orders,
      packShortHeld: orders,
      station: { id: loc.pack, ordersPackedToday: 2 * orders, productsPackedToday: 2 * units, packers },
    });
  }
});

it('keeps hospital totals and rows aligned and refuses moves of foreign, unassigned or inconsistent stock', async () => {
  const hospital = await hospitalOf(w);
  const mine = await stock(hospital, w.productId, w.clientId, 2);
  const foreign = await stock(hospital, w.product2Id, w.otherClientId, 7);
  const unassigned = await stock(hospital, w.productId, null, 11);
  const inconsistent = await stock(hospital, w.product2Id, w.clientId, 13);
  const foreignOrder = await order('other', w.otherClientId, 'Ready to Pack', true);
  await w.db
    .insert(schema.inventoryAllocations)
    .values({ inventoryId: mine, orderId: foreignOrder, qty: 1, status: 'Allocated' });
  for (const [clients, units] of [
    ['all', 33],
    [[w.clientId], 2],
    [[w.otherClientId], 7],
    [[], 0],
  ] as const) {
    expect.soft((await kpis(clients)).hospitalUnits).toBe(units);
    expect.soft(await hospitalWarehouses(w.db, scope(clients))).toMatchObject([{ units }]);
    expect.soft(await listHospitals(w.db, scope(clients), w.warehouseId)).toMatchObject([{ units }]);
  }
  const ctx = { ...w.ctx, scope: scope([w.clientId]) };
  expect(await listHospitals(w.db, ctx.scope, w.warehouseId)).toMatchObject([
    { heldForOrders: 0, stock: [{ inventoryId: mine, orders: [] }] },
  ]);
  const move = (inventoryId: string) =>
    moveBackFromHospital(w.db, ctx, { inventoryId, qty: 1, toLocationId: w.loc.storageA });
  for (const id of [foreign, unassigned, inconsistent])
    await expect(move(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(move(mine)).resolves.toMatchObject({ moved: 1 });
  expect((await kpis([w.clientId])).hospitalUnits).toBe(1);
});

it('counts 9 units for two assigned clients and excludes mismatched stock even when both owners are in scope', async () => {
  const hospital = await hospitalOf(w);
  const both = scope([w.clientId, w.otherClientId]);
  await stock(hospital, w.productId, w.clientId, 2);
  await stock(hospital, w.product2Id, w.otherClientId, 7);
  const inventoryId = await stock(hospital, w.product2Id, w.clientId, 13);
  expect((await kpis(both.clientIds)).hospitalUnits).toBe(9);
  expect(await hospitalWarehouses(w.db, both)).toMatchObject([{ units: 9 }]);
  expect(await listHospitals(w.db, both, w.warehouseId)).toMatchObject([{ units: 9, skus: 2 }]);
  await expect(
    moveBackFromHospital(
      w.db,
      { ...w.ctx, scope: both },
      { inventoryId, qty: 1, toLocationId: w.loc.storageA },
    ),
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect((await kpis('all')).hospitalUnits).toBe(22);
});
