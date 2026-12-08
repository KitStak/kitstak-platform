/**
 * F-50: an imported Shopify order kept only the line prices, so shipping, discounts and tax were
 * lost and the WMS total did not match the store (#1003: $24 against $32; #1005: $98 against
 * $103.20, Express shipping with BGTEST10 taking 10% off). Download Orders now stores the
 * shipping the customer paid, the discount and the tax, and the order total adds them up the way
 * Shopify does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { orderTotals } from '@/components/orders/wizard/order-form-model';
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

async function wmsTotal(number: string) {
  const { o, lines } = await orderByNumber(w, number);
  return {
    o,
    total: orderTotals(
      lines.map((l) => ({
        productId: l.productId,
        isKit: false,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        weightOz: 0,
      })),
      o.discount,
      { shipping: o.shippingPaid, tax: o.taxAmount },
    ).total,
  };
}

describe('F-50: Shopify order totals', () => {
  it('imports shipping, discount and tax so the totals match Shopify', async () => {
    const { method } = await shopifyStore(w);
    shop.feed = [
      shopifyOrder(5003, '#1003', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 24 }], {
        shipping_lines: [{ title: 'Standard', code: 'Standard', price: '8.00' }],
        total_discounts: '0.00',
        total_tax: '0.00',
        current_total_price: '32.00',
      }),
      shopifyOrder(5005, '#1005', [{ id: 2, sku: 'MLT-GADGET-02', quantity: 2, price: 49 }], {
        shipping_lines: [{ title: 'Express', code: 'Express', price: '15.00' }],
        discount_codes: [{ code: 'BGTEST10', amount: '9.80', type: 'percentage' }],
        total_discounts: '9.80',
        current_total_discounts: '9.80',
        total_tax: '0.00',
        current_total_price: '103.20',
      }),
      shopifyOrder(5006, '#1006', [{ id: 3, sku: 'MLT-WIDGET-01', quantity: 2, price: 10 }], {
        shipping_lines: [{ title: 'Standard', price: '5.00' }],
        total_tax: '2.10',
        current_total_tax: '2.10',
        current_total_price: '27.10',
      }),
    ];
    expect((await download(w, method.id)).success).toBe(3);

    const a = await wmsTotal('#1003');
    expect(a.o).toMatchObject({ salesPrice: 24, shippingPaid: 8, discount: 0, taxAmount: 0 });
    expect(a.total).toBe(32);

    const b = await wmsTotal('#1005');
    expect(b.o).toMatchObject({ salesPrice: 98, shippingPaid: 15, discount: 9.8, taxAmount: 0 });
    expect(b.total).toBe(103.2);

    const c = await wmsTotal('#1006');
    expect(c.o).toMatchObject({ shippingPaid: 5, taxAmount: 2.1 });
    expect(c.total).toBe(27.1);
  });

  it('does not add tax again when the store prices include tax', async () => {
    const { method } = await shopifyStore(w);
    shop.feed = [
      shopifyOrder(5007, '#1007', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 24 }], {
        taxes_included: true,
        total_tax: '4.00',
        current_total_price: '24.00',
      }),
    ];
    await download(w, method.id);
    const { o, total } = await wmsTotal('#1007');
    expect(o.taxAmount).toBe(0);
    expect(total).toBe(24);
  });

  it('moves shipping and tax with a store quantity edit', async () => {
    const { method } = await shopifyStore(w);
    const lines = (qty: number) => [{ id: 1, sku: 'MLT-WIDGET-01', quantity: qty, price: 48 }];
    shop.feed = [
      shopifyOrder(5009, '#1009', lines(3), {
        shipping_lines: [{ title: 'Standard', price: '8.00' }],
        total_tax: '3.00',
      }),
    ];
    await download(w, method.id);
    const edited = shopifyOrder(5009, '#1009', lines(3), {
      shipping_lines: [{ title: 'Standard', price: '8.00' }],
      total_tax: '3.00',
      current_total_tax: '2.00',
    });
    const item = (edited.line_items as Record<string, unknown>[])[0] as Record<string, unknown>;
    item.current_quantity = 2;
    item.fulfillable_quantity = 2;
    shop.feed = [edited];
    await download(w, method.id);
    const { o, total } = await wmsTotal('#1009');
    expect(o.salesPrice).toBe(96);
    expect(o.taxAmount).toBe(2);
    expect(total).toBe(106);
  });
});
