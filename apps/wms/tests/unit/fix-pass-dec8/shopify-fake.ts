/**
 * Fake Shopify store for the Dec 8 fix pass tests (F-49 to F-52): `fetch` is stubbed so
 * Download Orders reads `feed` from orders.json; nothing reaches the real Shopify API.
 */
import { vi } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { channelSettingsSchema, type ChannelSettingsInput } from '@/lib/domain-types';
import { encryptCredentials } from '@/server/integrations/crypto';
import { runChannelMethod } from '@/server/integrations/runtime/channel-runtime';
import type { World } from '../foundation/domain/fixtures';

export interface FakeShopify {
  feed: Record<string, unknown>[];
  readonly calls: URL[];
}

export function stubShopify(): FakeShopify {
  const fake: FakeShopify = { feed: [], calls: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      fake.calls.push(url);
      const path = url.pathname.replace(/^\/admin\/api\/[^/]+\//, '');
      const body = path === 'orders.json' ? { orders: fake.feed } : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return fake;
}

export interface LineSpec {
  readonly id: number;
  readonly sku: string;
  readonly quantity: number;
  readonly price?: number;
  /** Units already fulfilled on the store. */
  readonly fulfilled?: number;
}

export function shopifyOrder(
  id: number,
  name: string,
  lines: readonly LineSpec[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const items = lines.map((l) => ({
    id: l.id,
    product_id: 9000 + l.id,
    sku: l.sku,
    title: l.sku,
    quantity: l.quantity,
    current_quantity: l.quantity,
    fulfillable_quantity: l.quantity - (l.fulfilled ?? 0),
    price: String(l.price ?? 24),
    requires_shipping: true,
  }));
  const subtotal = items.reduce((s, l) => s + Number(l.price) * l.quantity, 0);
  return {
    id,
    name,
    created_at: '2026-12-01T18:00:00-06:00',
    updated_at: '2026-12-01T18:00:00-06:00',
    financial_status: 'paid',
    cancelled_at: null,
    cancel_reason: null,
    tags: '',
    email: 'buyer@example.com',
    total_price: subtotal.toFixed(2),
    current_total_price: subtotal.toFixed(2),
    subtotal_price: subtotal.toFixed(2),
    current_subtotal_price: subtotal.toFixed(2),
    line_items: items,
    shipping_lines: [],
    refunds: [],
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

export async function shopifyStore(w: World, settings: ChannelSettingsInput = {}) {
  const c = (
    await w.db
      .insert(schema.channelConnections)
      .values({
        provider: 'shopify',
        storeName: 'w2raum-8j',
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

export const download = async (w: World, methodId: string) =>
  await runChannelMethod(w.db, methodId, { manual: false });

export async function orderByNumber(w: World, number: string) {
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
