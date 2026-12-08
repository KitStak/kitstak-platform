/**
 * F-49: #1003 (SO000006) was shipped, then its $24 item was refunded with restock in Shopify, and
 * WMS showed nothing. Download Orders now brings back fulfilled orders that changed since the last
 * run when they carry a refund, and a refund on shipped units becomes an expected return (a
 * Pending RMA on the shipped order) when the store restocked them, or a note and an admin alert
 * when it did not. Each refund is handled once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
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

/** Marks the downloaded order shipped, as Ship would. */
async function shipInWms(number: string) {
  const { o, lines } = await orderByNumber(w, number);
  await w.db
    .update(schema.shipmentOrders)
    .set({ status: 'Shipped', shippedAt: '2026-12-01T18:18:00Z' })
    .where(eq(schema.shipmentOrders.id, o.id));
  for (const l of lines)
    await w.db
      .update(schema.orderLines)
      .set({ shippedQuantity: l.quantity, pickedQuantity: l.quantity, packedQuantity: l.quantity })
      .where(eq(schema.orderLines.id, l.id));
  return o;
}

/** The store order after fulfillment and a refund of `qty` units of line 1. */
function refunded(restockType: string, qty = 1, refundId = 77001) {
  const order = shopifyOrder(5003, '#1003', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 24 }], {
    fulfillment_status: 'fulfilled',
    financial_status: 'refunded',
    updated_at: '2026-12-01T18:40:00-06:00',
    refunds: [
      {
        id: refundId,
        created_at: '2026-12-01T18:40:00-06:00',
        note: 'Customer did not want it',
        refund_line_items: [
          {
            line_item_id: 1,
            quantity: qty,
            restock_type: restockType,
            line_item: { id: 1, sku: 'MLT-WIDGET-01', title: 'Widget' },
          },
        ],
      },
    ],
  });
  const item = (order.line_items as Record<string, unknown>[])[0] as Record<string, unknown>;
  item.current_quantity = 0;
  item.fulfillable_quantity = 0;
  return order;
}

const rmasFor = async (orderId: string) => {
  const ros = await w.db
    .select()
    .from(schema.returnOrders)
    .where(eq(schema.returnOrders.shipmentOrderId, orderId));
  const lines = ros.length
    ? await w.db
        .select()
        .from(schema.returnOrderLines)
        .where(eq(schema.returnOrderLines.returnOrderId, ros[0]?.id ?? ''))
    : [];
  return { ros, lines };
};

const notesOf = async (orderId: string) =>
  (
    await w.db
      .select()
      .from(schema.entityNotes)
      .where(
        and(eq(schema.entityNotes.entityType, 'shipment_order'), eq(schema.entityNotes.entityId, orderId)),
      )
  ).map((n) => n.body);

describe('F-49: Shopify refunds after shipping', () => {
  it('turns a restocked refund on a shipped order into an expected return, once', async () => {
    const { method } = await shopifyStore(w);
    shop.feed = [shopifyOrder(5003, '#1003', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 24 }])];
    await download(w, method.id);
    const o = await shipInWms('#1003');

    shop.feed = [refunded('return')];
    const run = await download(w, method.id);
    expect(run.error).toBe(0);
    const orderCalls = shop.calls.filter((u) => u.pathname.endsWith('/orders.json'));
    expect(orderCalls[0]?.searchParams.get('fulfillment_status')).toBe('unfulfilled');
    expect(orderCalls[1]?.searchParams.get('fulfillment_status')).toBeNull();
    expect(orderCalls[1]?.searchParams.get('updated_at_min')).toBeTruthy();

    const { ros, lines } = await rmasFor(o.id);
    expect(ros).toHaveLength(1);
    expect(ros[0]).toMatchObject({ status: 'Pending', clientId: w.clientId, warehouseId: w.warehouseId });
    expect(ros[0]?.note).toContain('Shopify refund #77001');
    expect(lines.map((l) => [l.productId, l.requestedQty])).toEqual([[w.productId, 1]]);
    expect((await notesOf(o.id)).join('\n')).toContain(`${ros[0]?.rmaCode} for the expected return`);
    const alerts = await w.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.kind, 'integration.store_order_changed'));
    expect(alerts.map((a) => a.title)).toContain(
      `${o.code}: Shopify refund, return ${ros[0]?.rmaCode} expected`,
    );
    expect((await orderByNumber(w, '#1003')).o.status).toBe('Shipped');

    // The next run sees the same refund again: nothing new.
    await download(w, method.id);
    expect((await rmasFor(o.id)).ros).toHaveLength(1);
  });

  it('notes and alerts a refund without restock instead of expecting a return', async () => {
    const { method } = await shopifyStore(w);
    shop.feed = [shopifyOrder(5003, '#1003', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 24 }])];
    await download(w, method.id);
    const o = await shipInWms('#1003');

    shop.feed = [refunded('no_restock')];
    await download(w, method.id);
    expect((await rmasFor(o.id)).ros).toHaveLength(0);
    const notes = (await notesOf(o.id)).join('\n');
    expect(notes).toContain('Shopify refund #77001');
    expect(notes).toContain('MLT-WIDGET-01 x 1 (no restock)');
  });

  it('skips a refunded order that was never downloaded', async () => {
    const { method } = await shopifyStore(w);
    await download(w, method.id);
    shop.feed = [refunded('return')];
    const run = await download(w, method.id);
    expect(run.error).toBe(0);
    expect(await w.db.select().from(schema.shipmentOrders)).toHaveLength(0);
    expect(await w.db.select().from(schema.channelMissingOrders)).toHaveLength(0);
  });
});
