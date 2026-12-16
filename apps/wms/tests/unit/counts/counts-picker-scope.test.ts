import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import type { Scope } from '@/server/auth/scope';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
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
