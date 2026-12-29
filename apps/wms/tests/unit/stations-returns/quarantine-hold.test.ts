/**
 * F-04: a return received as Quarantine is held, not sellable. It must not be free for any allocator
 * (shipment order allocation, work order component sourcing, ATP pickable) until it is released by
 * clearing its damage reason (Inventory > Change attributes).
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { getAtp } from '@/server/domain/atp';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { changeAttributes } from '@/server/repositories/inventory-commands';
import { bucketSql } from '@/server/repositories/inventory-by-location';
import { dbAll } from '@/server/db/sql';
import { partitionSelection, type BucketRow } from '@/components/inventory/by-location-types';
import type { ScopedCtx } from '@/server/repositories/returns';
import {
  QUARANTINE_DAMAGE_REASON,
  receiveManual,
  receiveManualSchema,
} from '@/server/repositories/returns-receive';
import { candidateBuckets } from '@/server/repositories/work-orders-commands';
import type { WorkOrderRecord } from '@/server/repositories/work-orders';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let ctx: ScopedCtx;

beforeEach(async () => {
  w = await createWorld();
  ctx = { ...w.ctx, scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } } as ScopedCtx;
});
afterEach(() => w.close());

const receiveAs = async (disposition: 'Quarantine' | 'Restock', quantity = 1) =>
  await receiveManual(
    w.db,
    ctx,
    receiveManualSchema.parse({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      stationLocationId: w.loc.returns,
      customerName: 'Walk-in',
      items: [{ productId: w.productId, quantity, disposition }],
    }),
  );

const bucketsAtStation = async () =>
  await w.db
    .select()
    .from(schema.inventory)
    .where(and(eq(schema.inventory.locationId, w.loc.returns), eq(schema.inventory.productId, w.productId)));

const allocatedQty = async (orderId: string) =>
  (await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, orderId))).reduce(
    (s, l) => s + l.allocatedQuantity,
    0,
  );

const woSources = async () =>
  await candidateBuckets(
    w.db,
    { warehouseId: w.warehouseId, clientId: w.clientId } as unknown as WorkOrderRecord,
    {
      componentProductId: w.productId,
      locationId: null,
      lpId: null,
      lotNumber: null,
      expiryDate: null,
    } as unknown as Parameters<typeof candidateBuckets>[2],
  );

const pickable = async () => (await getAtp(w.db, { productIds: [w.productId] }))[0]?.pickable ?? 0;

describe('Quarantine disposition (F-04)', () => {
  it('holds the unit at the station as non-allocatable stock', async () => {
    await receiveAs('Quarantine');
    const [b] = await bucketsAtStation();
    expect(b).toMatchObject({ onHand: 1, allocated: 0, damaged: 1, damageReason: QUARANTINE_DAMAGE_REASON });
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('is skipped by shipment order allocation, work order sourcing and ATP until released', async () => {
    await receiveAs('Quarantine');
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    const first = await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
    expect(first.allocated).toEqual([]);
    expect(await allocatedQty(o.id)).toBe(0);
    expect(await woSources()).toEqual([]);
    expect(await pickable()).toBe(0);

    // Release: clear the damage reason (Inventory > Change attributes). The unit becomes sellable.
    const [held] = await bucketsAtStation();
    const readGrid = () =>
      dbAll<BucketRow>(w.db, bucketSql({ warehouseIds: [w.warehouseId], clientIds: [w.clientId] }));
    const heldRows = await readGrid();
    expect(heldRows).toMatchObject([{ freeQty: 0, freePackQty: 0 }]);
    expect(partitionSelection(heldRows).eligible).toMatchObject([{ freeQty: 1, freePackQty: 1 }]);
    const res = await changeAttributes(w.db, ctx, {
      ids: [held?.id ?? ''],
      attribute: 'damageReason',
      value: null,
    });
    expect(res.failed).toEqual([]);
    expect(await readGrid()).toMatchObject([{ freeQty: 1, freePackQty: 1 }]);
    expect((await woSources()).map((b) => b.onHand)).toEqual([1]);
    expect(await pickable()).toBe(1);
    const second = await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
    expect(second.allocated).toEqual([o.id]);
    expect(await allocatedQty(o.id)).toBe(1);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('leaves Restock at the station sellable', async () => {
    await receiveAs('Restock');
    const [b] = await bucketsAtStation();
    expect(b).toMatchObject({ onHand: 1, damaged: 0, damageReason: null });
    expect(await pickable()).toBe(1);
  });
});
