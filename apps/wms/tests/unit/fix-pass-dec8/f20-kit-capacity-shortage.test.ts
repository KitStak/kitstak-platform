/**
 * F-20: kit figures agree with component stock and kit shortages are visible on the order.
 *  - Kit Inventory: Pending Order Qty is demand not yet allocated, and Total Inventory Capacity
 *    adds only built kits that no order holds.
 *  - Product detail: component Available and Buildable use the usable free stock Kit Inventory
 *    uses; the ATP table carries Buildable for kits.
 *  - A kit order that fails allocation on Create job is Shortage with its reason on the order, and
 *    the shortage explanation names the kit's components.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jobSubmitIds } from '@/components/orders/bulk/order-job-modal';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { computeKitStats } from '@/server/repositories/kits';
import { getOrderDetail } from '@/server/repositories/orders';
import { explainShortages } from '@/server/repositories/orders-outbound-insights';
import { getProductDetail } from '@/server/repositories/products-detail';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
const scope = () => ({ warehouseIds: [w.warehouseId], clientIds: 'all' as const });

const kit = async (sku: string, kitType: 'Kit to Order' | 'Kit to Stock') => {
  const id = (
    await w.db
      .insert(schema.products)
      .values({
        clientId: w.clientId,
        sku,
        barcode: sku,
        name: sku,
        category: 'General',
        weightOz: 0,
        lengthIn: 6,
        widthIn: 4,
        heightIn: 4,
        price: 40,
        status: 'Active',
        isKit: true,
        productCategory: 'Kit',
        kitType,
      })
      .returning()
  )[0].id;
  await w.db.insert(schema.kitComponents).values([
    { kitProductId: id, componentProductId: w.productId, quantity: 2 },
    { kitProductId: id, componentProductId: w.product2Id, quantity: 1 },
  ]);
  return id;
};

const stock = async (productId: string, qty: number, locationId = w.loc.storageA) =>
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId,
    locationId,
    qty,
  });
const statusOf = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0]
    ?.status;

beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

describe('F-20 Kit Inventory capacity', () => {
  it('does not count built kits already allocated to orders, in demand or capacity', async () => {
    const kitId = await kit('KIT-STK', 'Kit to Stock');
    await stock(kitId, 10);
    await stock(w.productId, 20);
    await stock(w.product2Id, 10);
    const held = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 6 }]));
    expect(
      (await allocateOrders(w.db, w.ctx, { orderIds: [held.id], warehouseId: w.warehouseId })).allocated,
    ).toEqual([held.id]);
    await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 8 }]));
    const row = (await computeKitStats(w.db)).find((r) => r.kitProductId === kitId);
    expect(row).toMatchObject({
      currentInventoryQty: 10,
      netKittingCapacity: 10,
      // 8 kits still need stock; 6 are allocated from the 10 built.
      pendingOrderQty: 8,
      // 10 buildable + 4 built kits nobody holds.
      totalInventoryCapacity: 14,
      requiredKittingQty: 4,
    });
  });
});

describe('F-20 product detail buildable kits', () => {
  it('uses usable free component stock and shows Buildable next to ATP', async () => {
    const kitId = await kit('KIT-STK', 'Kit to Stock');
    await stock(w.productId, 20);
    await stock(w.product2Id, 10);
    // In a "prevent allocation" tote: on hand, but no kit can be built from it.
    await stock(w.product2Id, 50, w.loc.pick);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 15 }]));
    expect(await statusOf(order.id)).toBe('Open');
    const d = await getProductDetail(w.db, scope(), scope(), kitId);
    if (!d) throw new Error('detail');
    const gadget = d.components.find((c) => c.id === w.product2Id);
    expect(gadget).toMatchObject({ available: 10, onHand: 60 });
    expect(d.atp).toHaveLength(1);
    expect(d.atp[0]).toMatchObject({ currentAtp: -15, buildable: 10 });
  });

  it('a Kit to Order kit: ATP, Pickable and Buildable all come from component stock', async () => {
    const kitId = await kit('KIT-KTO', 'Kit to Order');
    await stock(w.productId, 200);
    await stock(w.product2Id, 95);
    await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 5 }]));
    const d = await getProductDetail(w.db, scope(), scope(), kitId);
    if (!d) throw new Error('detail');
    expect(d.atp[0]).toMatchObject({ currentAtp: 90, pickable: 95, buildable: 95 });
  });
});

describe('F-20 kit orders that fail allocation', () => {
  it('Create job marks a short kit order Shortage and the order shows why', async () => {
    const kitId = await kit('KIT-KTO', 'Kit to Order');
    await stock(w.productId, 4);
    await stock(w.product2Id, 10);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 3 }]));
    const res = await createJobsFromOrders(w.db, w.ctx, { orderIds: [order.id], jobTypeId: w.jobTypeId });
    expect(res.failed.map((f) => f.id)).toEqual([order.id]);
    expect(await statusOf(order.id)).toBe('Shortage');
    const detail = await getOrderDetail(w.db, { scope: scope() }, order.id);
    expect(detail?.shortage?.lines).toEqual([
      expect.objectContaining({ sku: 'MLT-WIDGET-01', kitSku: 'KIT-KTO', shortQty: 2, freeQty: 4 }),
    ]);
  });

  it('an order with stock has no shortage panel', async () => {
    await stock(w.productId, 10);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 3 }]));
    expect((await getOrderDetail(w.db, { scope: scope() }, order.id))?.shortage).toBeNull();
  });

  it('the dry run explains a kit order by its components, not the kit SKU', async () => {
    const kitId = await kit('KIT-KTO', 'Kit to Order');
    await stock(w.productId, 4);
    await stock(w.product2Id, 10);
    const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: 3 }]));
    const out = await explainShortages(w.db, scope(), [order.id]);
    expect(out[order.id]?.summary).toBe(
      'MLT-WIDGET-01 (kit KIT-KTO) needs 6, 4 allocatable, no more stock in this warehouse.',
    );
  });

  it('the job dialog sends orders it could not allocate along with the eligible ones', () => {
    const dry = {
      eligible: ['a'],
      ineligible: [
        { id: 'b', message: 'Order SO2 could not be fully allocated; it is in Shortage.' },
        { id: 'c', message: 'Order SO3 does not meet the conditions of job type MULTI.' },
      ],
    };
    expect(jobSubmitIds(dry, ['a', 'b', 'c'])).toEqual({ orderIds: ['a', 'b'], shortIds: ['b'] });
    expect(jobSubmitIds(undefined, ['a'])).toEqual({ orderIds: ['a'], shortIds: [] });
  });
});
