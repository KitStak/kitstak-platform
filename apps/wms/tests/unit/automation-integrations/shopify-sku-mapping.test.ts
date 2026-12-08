/**
 * F-64: store SKUs that differ from WMS SKUs. A product listing on the connection that is linked
 * to a WMS product is the SKU mapping (store SKU to WMS product). Download Orders uses it before
 * the exact SKU match, and every run says which store SKU had no match.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { channelSettingsSchema, type ChannelSettingsInput } from '@/lib/domain-types';
import { encryptCredentials } from '@/server/integrations/crypto';
import { runChannelMethod } from '@/server/integrations/runtime/channel-runtime';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let feed: Record<string, unknown>[] = [];

beforeEach(async () => {
  w = await createWorld();
  feed = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname.replace(/^\/admin\/api\/[^/]+\//, '');
      return new Response(JSON.stringify(path === 'orders.json' ? { orders: feed } : {}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await w.close();
});

interface LineSpec {
  readonly id: number;
  readonly sku: string;
  readonly quantity: number;
  readonly current?: number;
}

function shopifyOrder(
  id: number,
  name: string,
  lines: readonly LineSpec[],
  extra: Record<string, unknown> = {},
) {
  const items = lines.map((l) => ({
    id: l.id,
    product_id: 9000 + l.id,
    sku: l.sku,
    title: l.sku,
    quantity: l.quantity,
    current_quantity: l.current ?? l.quantity,
    fulfillable_quantity: l.current ?? l.quantity,
    price: '20',
    requires_shipping: true,
  }));
  const total = items.reduce((s, l) => s + 20 * l.quantity, 0).toFixed(2);
  const current = items.reduce((s, l) => s + 20 * l.current_quantity, 0).toFixed(2);
  return {
    id,
    name,
    created_at: '2026-12-05T18:00:00-06:00',
    updated_at: '2026-12-05T18:00:00-06:00',
    financial_status: 'paid',
    cancelled_at: null,
    tags: '',
    email: 'buyer@example.com',
    total_price: total,
    current_total_price: current,
    subtotal_price: total,
    current_subtotal_price: current,
    line_items: items,
    shipping_address: {
      first_name: 'Jane',
      last_name: 'Doe',
      address1: '200 Oak Ave',
      city: 'Little Rock',
      province_code: 'AR',
      zip: '72201',
      country: 'United States',
    },
    ...extra,
  };
}

async function shopifyStore(storeName = 'test-store', settings: ChannelSettingsInput = {}) {
  const c = (
    await w.db
      .insert(schema.channelConnections)
      .values({
        provider: 'shopify',
        storeName,
        clientId: w.clientId,
        distribution: 'Custom App',
        authMethod: 'Access Token',
        apiVersion: 'Rest API',
        status: 'Completed',
        credentialsEnc: encryptCredentials({ accessToken: 'shpat_test' }),
        settings: channelSettingsSchema.parse({
          ...settings,
          orders: { skipAddressVerification: true, ...(settings.orders ?? {}) },
        }),
      })
      .returning()
  )[0];
  await w.db.insert(schema.channelLocationMappings).values({
    connectionId: c.id,
    channelLocationId: '1',
    channelLocationName: 'Main',
    warehouseId: w.warehouseId,
  });
  const method = (
    await w.db
      .insert(schema.channelMethods)
      .values({ connectionId: c.id, method: 'Download Orders', status: 'Active', intervalMinutes: 15 })
      .returning()
  )[0];
  return { c, method };
}

/** A store listing (from Download Products) mapped to a WMS product, or left unmapped. */
async function listing(connectionId: string, sellerSku: string, productId: string | null) {
  await w.db.insert(schema.productListings).values({
    channelConnectionId: connectionId,
    clientId: w.clientId,
    sellerSku,
    channelProductId: `var-${sellerSku}`,
    name: sellerSku,
    productId,
    linkedAt: productId ? new Date().toISOString() : null,
  });
}

const download = async (methodId: string) => await runChannelMethod(w.db, methodId, { manual: true });

async function linesOf(number: string) {
  const o = (
    await w.db
      .select()
      .from(schema.shipmentOrders)
      .where(eq(schema.shipmentOrders.storeOrderNumber, number))
      .limit(1)
  )[0];
  if (!o) throw new Error(`No WMS order for ${number}`);
  const lines = await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id));
  return { o, lines };
}

const runItems = async () =>
  (await w.db.select().from(schema.channelRunItems)).map((i) => ({
    ...i,
    props: JSON.parse(i.properties) as Record<string, unknown>,
  }));

describe('F-64: store SKU mapping on Download Orders', () => {
  it('imports a store SKU through the mapped listing when the SKUs differ', async () => {
    const { c, method } = await shopifyStore();
    await listing(c.id, 'GLOW-SERUM-30ML', w.productId);
    feed = [shopifyOrder(6001, '#2001', [{ id: 1, sku: 'GLOW-SERUM-30ML', quantity: 2 }])];

    const run = await download(method.id);
    expect(run.error).toBe(0);
    expect(run.success).toBe(1);
    const { lines } = await linesOf('#2001');
    expect(lines.map((l) => [l.productId, l.quantity])).toEqual([[w.productId, 2]]);
    const item = (await runItems()).find((i) => i.success);
    expect(item?.props.mappedSkus).toBe('GLOW-SERUM-30ML to MLT-WIDGET-01');
  });

  it('prefers the mapping over a WMS product that happens to share the store SKU', async () => {
    const { c, method } = await shopifyStore();
    // The store sells the gadget under the widget's SKU; the mapping says which product ships.
    await listing(c.id, 'MLT-WIDGET-01', w.product2Id);
    feed = [shopifyOrder(6002, '#2002', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    const { lines } = await linesOf('#2002');
    expect(lines.map((l) => l.productId)).toEqual([w.product2Id]);
  });

  it('falls back to the exact SKU when the listing is not mapped', async () => {
    const { c, method } = await shopifyStore();
    await listing(c.id, 'MLT-WIDGET-01', null);
    feed = [shopifyOrder(6003, '#2003', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    const { lines } = await linesOf('#2003');
    expect(lines.map((l) => l.productId)).toEqual([w.productId]);
  });

  it('ignores a mapping saved on a different store connection', async () => {
    const other = await shopifyStore('other-store');
    await listing(other.c.id, 'GLOW-SERUM-30ML', w.productId);
    const { method } = await shopifyStore();
    feed = [shopifyOrder(6004, '#2004', [{ id: 1, sku: 'GLOW-SERUM-30ML', quantity: 1 }])];
    const run = await download(method.id);
    expect(run.error).toBe(1);
  });

  it('applies a store quantity edit to a line imported through a mapping', async () => {
    const { c, method } = await shopifyStore();
    await listing(c.id, 'GLOW-SERUM-30ML', w.productId);
    feed = [shopifyOrder(6005, '#2005', [{ id: 1, sku: 'GLOW-SERUM-30ML', quantity: 3 }])];
    await download(method.id);
    feed = [
      shopifyOrder(6005, '#2005', [{ id: 1, sku: 'GLOW-SERUM-30ML', quantity: 3, current: 2 }], {
        updated_at: '2026-12-05T18:35:00-06:00',
      }),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(0);
    const { o, lines } = await linesOf('#2005');
    expect(o.status).toBe('Open');
    expect(lines.map((l) => [l.productId, l.quantity])).toEqual([[w.productId, 2]]);
  });
});

describe('F-64: unmatched store SKUs are named on the run', () => {
  it('names the unmatched store SKU on a failed order', async () => {
    const { method } = await shopifyStore();
    feed = [
      shopifyOrder(6101, '#2101', [
        { id: 1, sku: 'MLT-WIDGET-01', quantity: 1 },
        { id: 2, sku: 'NO-SUCH-SKU', quantity: 1 },
      ]),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(1);
    const failed = (await runItems()).find((i) => !i.success);
    expect(failed?.errorMessage).toMatch(/SKU not found: NO-SUCH-SKU/);
    expect(failed?.props.unmatchedSkus).toBe('NO-SUCH-SKU');
    expect(failed?.sellerSku).toBe('NO-SUCH-SKU');
  });

  it('names the unmatched store SKU on a partial order that was created', async () => {
    const { method } = await shopifyStore('test-store', { orders: { partialOrders: true } });
    feed = [
      shopifyOrder(6102, '#2102', [
        { id: 1, sku: 'MLT-WIDGET-01', quantity: 1 },
        { id: 2, sku: 'NO-SUCH-SKU', quantity: 1 },
      ]),
    ];
    const run = await download(method.id);
    expect(run.success).toBe(1);
    const ok = (await runItems()).find((i) => i.success);
    expect(ok?.props.unmatchedSkus).toBe('NO-SUCH-SKU');
    expect(ok?.sellerSku).toBe('NO-SUCH-SKU');
    const { o } = await linesOf('#2102');
    expect(o.note).toMatch(/NO-SUCH-SKU not found/);
  });
});
