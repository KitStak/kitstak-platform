/**
 * F-52: Shopify kit SKUs (GLW-K201 to GLW-K205) imported as one line with 0.00 oz, because the
 * kit product has no weight of its own. Decision for this fix pass: a kit line imports as one
 * line on the kit product for both kit types (Kit to Order kits are exploded into components at
 * allocation, F-01; Kit to Stock kits are stocked and shipped as a unit), and the order weight
 * uses the kit's own weight when set, else its components' weight.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import { getOrderDetail } from '@/server/repositories/orders';
import { createWorld, type World } from '../foundation/domain/fixtures';
import {
  download,
  orderByNumber,
  shopifyOrder,
  shopifyStore,
  stubShopify,
  type FakeShopify,
} from './shopify-fake';

let w: World;
let shop: FakeShopify;
beforeEach(async () => {
  w = await createWorld();
  shop = stubShopify();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await w.close();
});

async function kit(sku: string, kitType: 'Kit to Order' | 'Kit to Stock', weightOz: number) {
  const id = (
    await w.db
      .insert(schema.products)
      .values({
        clientId: w.clientId,
        sku,
        barcode: sku,
        name: `Glow kit ${sku}`,
        category: 'Kit',
        productCategory: 'Kit',
        isKit: true,
        kitType,
        weightOz,
        lengthIn: 6,
        widthIn: 6,
        heightIn: 3,
        price: 40,
        status: 'Active',
      })
      .returning()
  )[0].id;
  // Fixture products weigh 8 oz each: 2 widgets + 1 gadget = 24 oz.
  await w.db.insert(schema.kitComponents).values([
    { kitProductId: id, componentProductId: w.productId, quantity: 2 },
    { kitProductId: id, componentProductId: w.product2Id, quantity: 1 },
  ]);
  return id;
}

describe('F-52: Shopify kit SKUs', () => {
  it('imports kit lines on the kit product with the kit weight', async () => {
    const toOrder = await kit('GLW-K201', 'Kit to Order', 0);
    const toStock = await kit('GLW-K202', 'Kit to Stock', 12);
    const { method } = await shopifyStore(w);
    shop.feed = [
      shopifyOrder(5004, '#1004', [{ id: 1, sku: 'GLW-K201', quantity: 1, price: 40 }]),
      shopifyOrder(5008, '#1008', [
        { id: 2, sku: 'GLW-K201', quantity: 2, price: 40 },
        { id: 3, sku: 'GLW-K202', quantity: 1, price: 40 },
      ]),
    ];
    expect((await download(w, method.id)).success).toBe(2);

    const a = await orderByNumber(w, '#1004');
    expect(a.lines.map((l) => [l.productId, l.quantity])).toEqual([[toOrder, 1]]);
    expect(a.o.totalWeightOz).toBe(24);

    const b = await orderByNumber(w, '#1008');
    expect(b.lines.map((l) => l.productId).sort()).toEqual([toOrder, toStock].sort());
    expect(b.o.totalWeightOz).toBe(2 * 24 + 12);

    const detail = await getOrderDetail(
      w.db,
      { scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } },
      a.o.code,
    );
    expect(detail?.lines.map((l) => ({ isKit: l.isKit, weightOz: l.weightOz }))).toEqual([
      { isKit: true, weightOz: 24 },
    ]);
  });
});
