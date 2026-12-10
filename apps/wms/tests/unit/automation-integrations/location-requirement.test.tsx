// @vitest-environment jsdom
/**
 * F-62: saving a store connection with orders, inventory or shipments turned on needs at least one
 * store location linked to a warehouse. The Edit drawer says so up front, on every tab, instead of
 * only failing when Save is clicked.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { channelSettingsSchema } from '@/lib/domain-types';
import { createQueryClient, QueryProvider } from '@/lib/query-client';
import { EditStoreDrawer } from '@/components/integrations/channels/edit-store-drawer';
import type { ChannelConnectionDetail } from '@/server/repositories/channels';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/integrations/channels/shopify',
  useSearchParams: () => new URLSearchParams(),
}));

function detail(mappings: ChannelConnectionDetail['mappings'], download = true): ChannelConnectionDetail {
  return {
    id: 'c1',
    provider: 'shopify',
    storeName: 'bluebird-main',
    clientId: 'cl1',
    clientName: 'Bluebird',
    distribution: 'Custom App',
    isSandbox: false,
    demoFeed: false,
    status: 'Completed',
    isActive: true,
    warehouses: mappings.map((m) => m.warehouseCode),
    activeMethods: 0,
    pauseReason: null,
    lastOrderAt: null,
    openMissing: 0,
    createdAt: '2026-12-01T00:00:00Z',
    version: 1,
    authMethod: 'Access Token',
    apiVersion: 'Rest API',
    credentialHints: {},
    settings: channelSettingsSchema.parse({ orders: { download } }),
    mappings,
    methods: [],
    counts: { orders: 0, listings: 0, runs: 0 },
  };
}

let current: ChannelConnectionDetail;

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      const ok = (data: unknown) =>
        new Response(JSON.stringify({ success: true, data }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      if (path === '/api/channels/c1') return ok(current);
      if (path === '/api/channels/c1/locations') return ok([{ id: 'L1', name: 'Shop location' }]);
      return new Response(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const open = () =>
  render(
    <QueryProvider client={createQueryClient()}>
      <EditStoreDrawer id="c1" onOpenChange={() => {}} onSaved={() => {}} />
    </QueryProvider>,
  );

describe('F-62: location to warehouse requirement', () => {
  it('says up front, on the General tab, that a location must be linked before saving', async () => {
    current = detail([]);
    open();
    expect(await screen.findByText('Link a store location to a warehouse')).toBeTruthy();
    expect(
      screen.getByText(/before you can save with orders, inventory or shipments turned on/),
    ).toBeTruthy();
  });

  it('takes the user to the Warehouse tab from the notice', async () => {
    const user = userEvent.setup();
    current = detail([]);
    open();
    await user.click(await screen.findByRole('button', { name: 'Link a location' }));
    expect(screen.getByText('Link store fulfillment locations with KitStak')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Link a location' })).toBeNull();
  });

  it('shows no notice once a location is linked', async () => {
    current = detail([
      {
        id: 'm1',
        channelLocationId: 'L1',
        channelLocationName: 'Shop location',
        warehouseId: 'w1',
        warehouseCode: 'TEAM21',
      },
    ]);
    open();
    expect(await screen.findByText('Edit store connection · bluebird-main')).toBeTruthy();
    expect(screen.queryByText('Link a store location to a warehouse')).toBeNull();
  });
});
