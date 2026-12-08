/**
 * F-51: Shopify shipping methods (Standard, Express) were not imported, so carrier, service and
 * requested option were empty on every downloaded order. Download Orders now stores the checkout
 * shipping line title as the requested option, and the connection's Shipping methods mapping
 * (store method to KitStak carrier service) sets the order's carrier and service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { editStoreSchema } from '@/lib/grid-defs/integrations/channels';
import { channelSettingsSchema } from '@/lib/domain-types';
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

const line = (id: number) => [{ id, sku: 'MLT-WIDGET-01', quantity: 1 }];
const ship = (title: string, price = '8.00') => ({ shipping_lines: [{ title, code: title, price }] });

describe('F-51: Shopify shipping methods', () => {
  it('stores the shipping method and applies the mapped carrier service', async () => {
    const service = (
      await w.db
        .select()
        .from(schema.carrierServices)
        .where(eq(schema.carrierServices.id, w.serviceIds.nextDay))
    )[0];
    if (!service) throw new Error('world has no next-day service');
    const { method } = await shopifyStore(w, {
      orders: { shippingMethods: [{ storeMethod: 'express', carrierServiceId: service.id }] },
    });
    shop.feed = [
      shopifyOrder(5003, '#1003', line(1), ship('Standard')),
      shopifyOrder(5005, '#1005', line(2), ship('Express', '15.00')),
      shopifyOrder(5006, '#1006', line(3)),
    ];
    expect((await download(w, method.id)).success).toBe(3);

    const standard = (await orderByNumber(w, '#1003')).o;
    expect(standard.requestedShippingOption).toBe('Standard');
    expect(standard.carrierServiceId).toBeNull();

    const express = (await orderByNumber(w, '#1005')).o;
    expect(express).toMatchObject({
      requestedShippingOption: 'Express',
      carrierServiceId: service.id,
      carrierConnectionId: service.connectionId,
      carrier: service.carrierCode,
      shippingService: service.name,
    });

    expect((await orderByNumber(w, '#1006')).o.requestedShippingOption).toBeNull();
  });

  it('keeps the requested option and explains when the mapped service is not available', async () => {
    await w.db
      .update(schema.carrierServices)
      .set({ isActive: false })
      .where(eq(schema.carrierServices.id, w.serviceIds.ground));
    const { method } = await shopifyStore(w, {
      orders: { shippingMethods: [{ storeMethod: 'Standard', carrierServiceId: w.serviceIds.ground }] },
    });
    shop.feed = [shopifyOrder(5003, '#1003', line(1), ship('Standard'))];
    expect((await download(w, method.id)).success).toBe(1);
    const { o } = await orderByNumber(w, '#1003');
    expect(o.requestedShippingOption).toBe('Standard');
    expect(o.carrierServiceId).toBeNull();
    expect(o.note).toContain(
      'Shipping method "Standard" is mapped to a carrier service that is no longer active',
    );
  });

  it('rejects the same store method mapped twice', () => {
    const settings = channelSettingsSchema.parse({
      orders: {
        shippingMethods: [
          { storeMethod: 'Express', carrierServiceId: 'a' },
          { storeMethod: ' express ', carrierServiceId: 'b' },
        ],
      },
    });
    const res = editStoreSchema.safeParse({
      storeName: 'w2raum-8j',
      isActive: true,
      apiVersion: 'Rest API',
      mappings: [],
      settings,
      version: 1,
    });
    expect(res.success).toBe(false);
    expect(res.error?.issues.map((i) => i.path.join('.'))).toContain(
      'settings.orders.shippingMethods.1.storeMethod',
    );
  });
});
