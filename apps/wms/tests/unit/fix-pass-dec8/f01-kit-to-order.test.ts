/**
 * F-01: Kit to Order lines allocate their components (kit qty x component qty), are picked,
 * packed and shipped as component lines, release cleanly, show ATP that agrees with Kit
 * Inventory, and a kit type change with open orders asks for a confirmation.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { allocateOrders, deallocate } from '@/server/domain/allocation';
import { getAtp } from '@/server/domain/atp';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { cancelOrders, createBackorder, createOrder } from '@/server/domain/orders';
import { shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { emptyProductForm, type ProductInput } from '@/lib/grid-defs/products/product-form';
import { computeKitStats } from '@/server/repositories/kits';
import { createProductFromWizard, updateProductFromWizard } from '@/server/repositories/products-commands';
import { getProductForm } from '@/server/repositories/products-detail';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let kitId: string;
const scope = () => ({ warehouseIds: [w.warehouseId], clientIds: 'all' as const });

beforeEach(async () => {
  w = await createWorld();
  // GLW-K201-F26 style kit: 2 x product + 1 x product2, assembled per order.
  kitId = (
    await w.db
      .insert(schema.products)
      .values({
        clientId: w.clientId,
        sku: 'GLW-K201-F26',
        barcode: 'GLW-K201-F26',
        name: 'Glow kit',
        category: 'General',
        weightOz: 0,
        lengthIn: 6,
        widthIn: 4,
        heightIn: 4,
        price: 40,
        status: 'Active',
        isKit: true,
        productCategory: 'Kit',
        kitType: 'Kit to Order',
      })
      .returning()
  )[0].id;
  await w.db.insert(schema.kitComponents).values([
    { kitProductId: kitId, componentProductId: w.productId, quantity: 2 },
    { kitProductId: kitId, componentProductId: w.product2Id, quantity: 1 },
  ]);
});
afterEach(() => w.close());

const stock = async (productId: string, qty: number, locationId = w.loc.storageA) =>
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId,
    locationId,
    qty,
  });
const kitOrder = async (kits: number) =>
  await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kitId, quantity: kits }]));
const alloc = async (id: string, mode?: 'full' | 'partial') =>
  await allocateOrders(w.db, w.ctx, { orderIds: [id], warehouseId: w.warehouseId, mode });
const linesOf = async (orderId: string) =>
  await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, orderId));
const statusOf = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0]
    ?.status;
const allocatedOf = async (productId: string) =>
  (await w.db.select().from(schema.inventory).where(eq(schema.inventory.productId, productId))).reduce(
    (s, b) => s + b.allocated,
    0,
  );
const clean = async () => expect(await ledger.reconcileLedger(w.db)).toEqual([]);

describe('F-01 Kit to Order allocation', () => {
  it('allocates the components of a kit line, not the kit SKU', async () => {
    await stock(w.productId, 10);
    await stock(w.product2Id, 10);
    const o = await kitOrder(3);
    const r = await alloc(o.id);
    expect(r.failed).toEqual([]);
    expect(r.allocated).toEqual([o.id]);
    expect(await statusOf(o.id)).toBe('Ready to Pick');
    expect(await w.db.select().from(schema.allocationExceptions)).toHaveLength(0);

    const lines = await linesOf(o.id);
    const kitLine = lines.find((l) => l.productId === kitId);
    expect(kitLine).toMatchObject({ quantity: 3, allocatedQuantity: 3, kitParentLineId: null });
    const comps = lines.filter((l) => l.kitParentLineId === kitLine?.id);
    expect(comps.map((l) => [l.productId, l.quantity, l.allocatedQuantity, l.kitProductId]).sort()).toEqual(
      [
        [w.productId, 6, 6, kitId],
        [w.product2Id, 3, 3, kitId],
      ].sort(),
    );
    expect(await allocatedOf(w.productId)).toBe(6);
    expect(await allocatedOf(w.product2Id)).toBe(3);
    expect(await allocatedOf(kitId)).toBe(0);
    await clean();
  });

  it('picks, packs and ships the components and completes the kit line', async () => {
    await stock(w.productId, 10);
    await stock(w.product2Id, 10);
    const o = await kitOrder(2);
    const {
      jobIds: [jobId],
    } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
    const tasks = await w.db.select().from(schema.tasks).where(eq(schema.tasks.jobId, jobId));
    const picks = tasks.filter((t) => t.taskType === 'Picking');
    // The pick list holds the components, never the kit SKU.
    expect(picks.map((t) => [t.productId, t.plannedQty]).sort()).toEqual(
      [
        [w.productId, 4],
        [w.product2Id, 2],
      ].sort(),
    );
    expect(tasks.some((t) => t.productId === kitId)).toBe(false);
    await execute(w.db, w.ctx, { taskIds: picks.map((t) => t.id), targetLocationId: w.loc.pick });
    // One packing task per component line; the kit line itself gets none.
    const packs = tasks.filter((t) => t.taskType === 'Packing');
    expect(packs.map((t) => [t.productId, t.plannedQty]).sort()).toEqual(
      [
        [w.productId, 4],
        [w.product2Id, 2],
      ].sort(),
    );
    await execute(w.db, w.ctx, { taskIds: packs.map((t) => t.id), targetLocationId: w.loc.pack });
    const kitLine = (await linesOf(o.id)).find((l) => l.productId === kitId);
    expect(kitLine).toMatchObject({ pickedQuantity: 2, packedQuantity: 2 });
    expect((await shipOrders(w.db, w.ctx, { orderIds: [o.id], requireLabel: false })).failed).toEqual([]);
    expect(await statusOf(o.id)).toBe('Shipped');
    const after = await linesOf(o.id);
    expect(after.find((l) => l.productId === kitId)?.shippedQuantity).toBe(2);
    expect(after.find((l) => l.productId === w.productId)?.shippedQuantity).toBe(4);
    expect(after.find((l) => l.productId === w.product2Id)?.shippedQuantity).toBe(2);
    await clean();
  });

  it('frees component reservations on deallocate and cancel', async () => {
    await stock(w.productId, 10);
    await stock(w.product2Id, 10);
    const o = await kitOrder(2);
    await alloc(o.id);
    expect(await allocatedOf(w.productId)).toBe(4);
    expect((await deallocate(w.db, w.ctx, { orderIds: [o.id] })).failed).toEqual([]);
    expect(await allocatedOf(w.productId)).toBe(0);
    expect(await allocatedOf(w.product2Id)).toBe(0);
    expect(await statusOf(o.id)).toBe('Open');
    // Back to the order as entered: just the kit line, nothing held.
    const lines = await linesOf(o.id);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ productId: kitId, quantity: 2, allocatedQuantity: 0 });

    await alloc(o.id);
    expect(await allocatedOf(w.product2Id)).toBe(2);
    expect((await cancelOrders(w.db, w.ctx, { ids: [o.id], reasonId: 'r1' })).failed).toEqual([]);
    expect(await allocatedOf(w.productId)).toBe(0);
    expect(await allocatedOf(w.product2Id)).toBe(0);
    expect(await statusOf(o.id)).toBe('Cancelled');
    await clean();
  });

  it('records the short component and keeps whole kits on partial allocation', async () => {
    await stock(w.productId, 5); // enough for 2 kits
    await stock(w.product2Id, 10);
    const o = await kitOrder(3);
    expect((await alloc(o.id)).shortage).toEqual([o.id]);
    expect(await allocatedOf(w.product2Id)).toBe(0);
    const ex = await w.db.select().from(schema.allocationExceptions);
    expect(ex.find((e) => e.explanation === 'Shortage')).toMatchObject({
      shortageProductId: w.productId,
      orderLineQty: 6,
      inventoryUomQty: 5,
    });

    await alloc(o.id, 'partial');
    const lines = await linesOf(o.id);
    expect(lines.find((l) => l.productId === kitId)?.allocatedQuantity).toBe(2);
    expect(await allocatedOf(w.productId)).toBe(4);
    expect(await allocatedOf(w.product2Id)).toBe(2);

    // The back order takes the missing kit, not loose components.
    const bo = await createBackorder(w.db, w.ctx, { orderId: o.id });
    const boLines = await linesOf(bo.id);
    expect(boLines.map((l) => [l.productId, l.quantity, l.kitParentLineId])).toEqual([[kitId, 1, null]]);
    const kept = await linesOf(o.id);
    expect(kept.map((l) => [l.productId, l.quantity, l.allocatedQuantity]).sort()).toEqual(
      [
        [kitId, 2, 2],
        [w.productId, 4, 4],
        [w.product2Id, 2, 2],
      ].sort(),
    );
    await clean();
  });
});

describe('F-01 Kit to Order ATP', () => {
  it('derives kit ATP from its components and agrees with Kit Inventory', async () => {
    await stock(w.productId, 10);
    await stock(w.product2Id, 4);
    const kitAtp = async () =>
      (await getAtp(w.db, { productIds: [kitId], warehouseIds: [w.warehouseId] })).find(
        (r) => r.productId === kitId,
      );
    const kitStats = async () => (await computeKitStats(w.db)).find((s) => s.kitProductId === kitId);
    expect(await kitAtp()).toMatchObject({ currentAtp: 4, pickable: 4, openSo: 0 });
    expect((await kitStats())?.netKittingCapacity).toBe(4);

    const o = await kitOrder(1);
    // Demand for one kit reserves 2 + 1 components in ATP before allocation.
    expect(await kitAtp()).toMatchObject({ currentAtp: 3, openSo: 1, allocatedSo: 0, pickable: 4 });
    const widget = (await getAtp(w.db, { productIds: [w.productId], warehouseIds: [w.warehouseId] }))[0];
    expect(widget).toMatchObject({ openSo: 2, currentAtp: 8 });

    await alloc(o.id);
    expect(await kitAtp()).toMatchObject({ currentAtp: 3, openSo: 1, allocatedSo: 1, pickable: 3 });
    expect((await kitStats())?.netKittingCapacity).toBe(3);
    const widgetAfter = (await getAtp(w.db, { productIds: [w.productId], warehouseIds: [w.warehouseId] }))[0];
    expect(widgetAfter).toMatchObject({ openSo: 2, allocatedSo: 2, currentAtp: 8 });
  });
});

describe('F-01 kit type change warning', () => {
  it('asks for a confirmation when open orders contain the kit', async () => {
    const ctx = { ...w.ctx, scope: scope() };
    const kit = await createProductFromWizard(w.db, ctx, {
      ...emptyProductForm('Kit', w.clientId),
      kitType: 'Kit to Order',
      sku: 'KTO-WARN',
      name: 'Warn kit',
      components: [{ productId: w.productId, sku: 'a', name: 'a', quantity: 1 }],
    } as ProductInput);
    await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kit.id, quantity: 1 }]));
    await createOrder(w.db, w.ctx, orderInput(w, [{ productId: kit.id, quantity: 2 }]));
    const form = await getProductForm(w.db, scope(), kit.id);
    const input = { ...form, kitType: 'Kit to Stock', version: kit.version } as ProductInput;
    await expect(async () => await updateProductFromWizard(w.db, ctx, kit.id, input)).rejects.toThrow(
      /2 open orders contain this kit/,
    );
    const updated = await updateProductFromWizard(w.db, ctx, kit.id, input, { confirmKitTypeChange: true });
    expect(updated.kitType).toBe('Kit to Stock');
  });
});
