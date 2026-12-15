import { afterEach, expect, it, vi } from 'vitest';
import { lifecycleFeed } from '@/server/integrations/sandbox-lifecycle';
import { sandboxAdapter } from '@/server/integrations/sandbox';
import type { AdapterContext, ChannelConnectionRow } from '@/server/integrations/channel-adapter';
const sandbox = sandboxAdapter([]);
const conn = (phase = 'placed') =>
  ({
    id: 'some-store',
    provider: 'shopify',
    distribution: 'API',
    credentialsEnc: null,
    settings: { sandboxLifecycle: { phase, sku: 'UNIT', kitSku: 'KIT' } },
    createdAt: '2026-10-01',
    updatedAt: '2026-10-02',
  }) as unknown as ChannelConnectionRow;
const ctx = {} as AdapterContext;
afterEach(() => {
  vi.unstubAllEnvs();
});
it('leaves ordinary stores, credentialed channels and production untouched', () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  expect(lifecycleFeed(conn(), sandbox)).toBe(sandbox);
  vi.stubEnv('VERCEL_ENV', 'preview');
  expect(lifecycleFeed({ ...conn(), settings: {} }, sandbox)).toBe(sandbox);
  expect(lifecycleFeed({ ...conn(), provider: 'shipstation' }, sandbox)).toBe(sandbox);
  expect(lifecycleFeed(conn('invalid'), sandbox)).toBe(sandbox);
  expect(lifecycleFeed({ ...conn(), credentialsEnc: 'present' }, sandbox)).toBe(sandbox);
  expect(lifecycleFeed({ ...conn(), distribution: 'Custom App' }, sandbox)).toBe(sandbox);
});
it('preserves the live Shopify adapter on a regular credentialed connection', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  const { adapterFor, isSandbox } = await import('@/server/integrations/runtime/channel-runtime');
  const { shopifyAdapter } = await import('@/server/integrations/shopify');
  const store = { ...conn(), distribution: 'Custom App' as const, credentialsEnc: 'present' };
  expect(isSandbox(store)).toBe(false);
  expect(isSandbox(conn())).toBe(true);
  expect(await adapterFor({} as Parameters<typeof adapterFor>[0], store)).toBe(shopifyAdapter);
}, 30_000);
it('replays Shopify checkout money, edits, cancellations and restock decisions by store ID', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  const feed = lifecycleFeed(conn(), sandbox);
  const first = await feed.fetchOrders(ctx, null);
  expect(first).toHaveLength(4);
  expect(first[0]).toMatchObject({
    taxAmount: 1.25,
    discountAmount: 2,
    shippingAmount: 5,
    totalPrice: 24.25,
    shippingMethod: 'Express',
    cancelledAt: null,
  });
  expect(first[3]?.lines[0]?.sku).toBe('KIT');
  const changed = lifecycleFeed(conn('adjusted'), sandbox);
  expect(changed.reconcilesExistingOrders).toBe(true);
  const second = await changed.fetchOrders(ctx, null);
  expect(second.map((x) => x.id)).toEqual(first.map((x) => x.id));
  expect(second[0]?.cancelReason).toBe('customer');
  expect(second[1]?.lines[0]?.quantity).toBe(3);
  expect(second[1]?.totalPrice).toBe(34.25);
  expect(second[2]?.refunds?.[0]?.lines.map((l) => l.restock)).toEqual([true, false]);
  expect(await changed.fetchOrdersById(ctx, [second[2]!.id])).toEqual([second[2]]);
});
