import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import type { Scope } from '@/server/auth/scope';
import * as schema from '@/server/db/schema';
import { ledger, countLockFor, HIDDEN_COUNT_PLAN } from '@/server/domain/ledger';
import { locationSummary } from '@/server/repositories/inventory-lookups';
import { locationLock } from '@/server/repositories/packing-locks';
import { componentAvailability } from '@/server/repositories/work-orders-availability';
import { moveBlockedReason } from '@/server/repositories/putaway-worklist';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { assertPostAllowed } from '@/server/repositories/counts-conflicts';
import { listPickProducts, listPickLps } from '@/server/repositories/counts-pickers';
import { createCountPlan } from '@/server/repositories/counts-plans';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let all: Scope;
let limited: Scope;
beforeEach(async () => {
  w = await createWorld();
  all = { warehouseIds: [w.warehouseId], clientIds: 'all' };
  limited = { ...all, clientIds: [w.clientId] };
});
afterEach(() => w.close());

function create(scope: Scope, code: string, productIds: string[] = [], lpIds: string[] = []) {
  return createCountPlan(w.db, w.ctx, { user: { id: w.userId }, scope } as AuthContext, {
    code,
    warehouseId: w.warehouseId,
    scheduledAt: new Date().toISOString(),
    description: null,
    lockLocations: true,
    countType: productIds.length ? 'SKU' : lpIds.length ? 'LP' : 'Location',
    productIds,
    lpIds,
    locationIds: productIds.length || lpIds.length ? [] : [w.loc.storageA],
  });
}
const product = async (scope: Scope, warehouseId = w.warehouseId) =>
  (await listPickProducts(w.db, scope, warehouseId, EMPTY_GRID_QUERY)).rows.find((r) => r.id === w.productId);
const plates = async (scope: Scope) => (await listPickLps(w.db, scope, w.warehouseId, EMPTY_GRID_QUERY)).rows;

it('keeps SKU conflicts active without exposing mixed-client plan codes or details', async () => {
  await w.db
    .update(schema.products)
    .set({ clientId: w.otherClientId })
    .where(eq(schema.products.id, w.product2Id));
  await create(all, 'PRIVATE-SKU', [w.productId, w.product2Id]);
  expect((await product(all))?.openCountCode).toBe('PRIVATE-SKU');
  expect((await product(limited))?.openCountCode).toBeNull();
  await expect(create(limited, 'DUP', [w.productId])).rejects.toMatchObject({
    message: 'A selection is already in an open count plan.',
  });
  await expect(create(all, 'DUP', [w.productId])).rejects.toThrow(/PRIVATE-SKU/);
});

it('confines a shared product’s plan code to its selected warehouse', async () => {
  await create(all, 'WAREHOUSE-ONE', [w.productId]);
  expect((await product(limited))?.openCountCode).toBe('WAREHOUSE-ONE');
  const second = { ...limited, warehouseIds: [w.warehouseId, 'other'] };
  expect((await product(second, 'other'))?.openCountCode).toBeNull();
});

it('keeps a whole-location lock private and excludes mixed ownership plates', async () => {
  const [type] = await w.db
    .insert(schema.lpTypes)
    .values({ warehouseId: w.warehouseId, code: 'PLT', numberPrefix: 'LP', numberLength: 6 })
    .returning();
  const [lp] = await w.db
    .insert(schema.licensePlates)
    .values({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      locationId: w.loc.storageA,
      number: 'LP000123',
      lpTypeId: type.id,
    })
    .returning();
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    productId: w.productId,
    clientId: w.clientId,
    locationId: w.loc.storageA,
    lpId: lp.id,
    qty: 2,
  });
  await create(all, 'PRIVATE-LOCK');
  expect((await plates(all))[0]?.openCountCode).toBe('PRIVATE-LOCK');
  expect((await plates(limited))[0]?.openCountCode).toBeNull();
  await expect(create(limited, 'DUP', [], [lp.id])).rejects.toMatchObject({
    message: 'A selection is already in an open count plan.',
  });
  await expect(
    assertPostAllowed(
      w.db,
      { id: 'other', lockLocations: false, createdAt: new Date().toISOString() },
      [{ id: w.loc.storageA, code: 'A' }],
      limited,
    ),
  ).rejects.toThrow(/locked by another count plan/);
  await w.db
    .update(schema.products)
    .set({ clientId: w.otherClientId })
    .where(eq(schema.products.id, w.productId));
  expect(await plates(limited)).toEqual([]);
  expect(await plates(all)).toHaveLength(1);
});

it('enforces a different client’s SKU lock without naming it on stock movement or placement', async () => {
  await w.db
    .update(schema.products)
    .set({ clientId: w.otherClientId })
    .where(eq(schema.products.id, w.product2Id));
  const stock = {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 3,
  };
  const { bucket } = await ledger.add(w.db, w.ctx, stock);
  await ledger.add(w.db, w.ctx, { ...stock, productId: w.product2Id, clientId: w.otherClientId });
  const plan = await create(all, 'PRIVATE-STOCK', [w.product2Id]);
  expect(await countLockFor(w.db, w.loc.storageA)).toBe(HIDDEN_COUNT_PLAN);
  expect(await countLockFor(w.db, w.loc.storageB)).toBeNull();
  expect(await locationLock(w.db, w.loc.storageA, limited)).toMatchObject({
    planId: null,
    planCode: HIDDEN_COUNT_PLAN,
  });
  expect(await locationLock(w.db, w.loc.storageA, all)).toMatchObject({
    planId: plan.id,
    planCode: plan.code,
  });
  const location = { id: w.loc.storageA, code: 'A', isLocked: false };
  expect(await moveBlockedReason(w.db, location, limited)).not.toContain(plan.code);
  expect(await moveBlockedReason(w.db, location, all)).toContain(plan.code);
  const summary = await locationSummary(w.db, { scope: limited } as AuthContext, w.loc.storageA);
  expect(summary.countLockPlan).toBe(HIDDEN_COUNT_PLAN);
  expect(summary.lockMessage).not.toContain(plan.code);
  const availability = await componentAvailability(w.db, {
    scope: limited,
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productIds: [w.productId],
  });
  expect(availability.get(w.productId)).toMatchObject({ lockedQty: 3, lockedBy: [HIDDEN_COUNT_PLAN] });
  const move = { inventoryId: bucket.id, qty: 1, toLocationId: w.loc.storageB };
  const hidden = {
    code: 'RULE_VIOLATION',
    message: 'This location is locked by another count plan.',
    details: undefined,
  };
  await expect(ledger.move(w.db, { ...w.ctx, scope: limited }, move)).rejects.toMatchObject(hidden);
  await expect(ledger.add(w.db, { ...w.ctx, scope: limited }, stock)).rejects.toMatchObject(hidden);
  await expect(
    ledger.allocate(w.db, { ...w.ctx, scope: limited }, { inventoryId: bucket.id, qty: 1 }),
  ).rejects.toMatchObject(hidden);
  await expect(ledger.move(w.db, { ...w.ctx, scope: all }, move)).rejects.toMatchObject({
    details: { countPlanCode: 'PRIVATE-STOCK' },
  });
});
