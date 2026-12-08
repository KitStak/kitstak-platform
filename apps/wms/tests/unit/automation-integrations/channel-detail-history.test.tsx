// @vitest-environment jsdom
/**
 * F-58: clicking a store on the channel connection list opens its read-only details, not the Edit
 * drawer. Edit stays a separate action.
 * F-57: the details list the store's recent runs, and each run opens its detail with what it did.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { channelSettingsSchema } from '@/lib/domain-types';
import { createQueryClient, QueryProvider } from '@/lib/query-client';
import type { ChannelConnectionDetail, ChannelConnectionRow } from '@/server/repositories/channels';
import type { RunRow } from '@/server/repositories/integration-logs';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/integrations/channels/shopify',
  useSearchParams: () => new URLSearchParams(),
}));

// Every action is granted, except Integration Logs view when a test turns it off.
const access = vi.hoisted(() => ({ logs: true }));
vi.mock('@/components/integrations/shared/shared', async (importActual) => ({
  ...(await importActual<typeof import('@/components/integrations/shared/shared')>()),
  usePagePerms: (page: string, actions: readonly string[]) => ({
    ...Object.fromEntries(
      actions.map((a) => [a, page === 'integrations.integration_logs' ? access.logs : true]),
    ),
    loading: false,
  }),
}));

import { ChannelConnectionsPage } from '@/components/integrations/channels/channel-connections-page';

const row: ChannelConnectionRow = {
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
  warehouses: ['TEAM21'],
  activeMethods: 1,
  pauseReason: null,
  lastOrderAt: '2026-12-01T18:00:00-06:00',
  openMissing: 0,
  createdAt: '2026-12-01T00:00:00Z',
  version: 1,
};

const detail: ChannelConnectionDetail = {
  ...row,
  authMethod: 'Access Token',
  apiVersion: 'Rest API',
  credentialHints: {},
  settings: channelSettingsSchema.parse({ orders: { download: true } }),
  mappings: [
    {
      id: 'm1',
      channelLocationId: 'L1',
      channelLocationName: 'Shop location',
      warehouseId: 'w1',
      warehouseCode: 'TEAM21',
    },
  ],
  methods: [],
  counts: { orders: 9, listings: 0, runs: 1 },
};

const run: RunRow = {
  id: 'r1',
  storeName: 'bluebird-main',
  provider: 'shopify',
  isSandbox: false,
  method: 'Download Orders',
  status: 'Partially Successful',
  successCount: 2,
  errorCount: 1,
  totalCount: 3,
  startedAt: '2026-12-01T18:37:00-06:00',
  endedAt: '2026-12-01T18:37:04-06:00',
};

beforeEach(() => {
  access.logs = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      const ok = (data: unknown) =>
        new Response(JSON.stringify({ success: true, data }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      if (path === '/api/channels/catalog') return ok([]);
      if (path === '/api/channels') return ok([row]);
      if (path === '/api/channels/c1') return ok(detail);
      if (path === '/api/integration-logs/history') return ok([run]);
      if (path === '/api/integration-logs/runs/r1')
        return ok({
          run,
          total: 3,
          breakdown: { imported: 1, storeChanges: 1, failed: 1 },
          items: [
            {
              id: 'i1',
              success: false,
              properties: JSON.stringify({ storeOrderNumber: '#1033' }),
              errorMessage: 'SKU not found: NOT-A-SKU',
              storeOrderNumber: '#1033',
              sellerSku: null,
              qty: null,
              at: run.startedAt,
              orderId: null,
            },
          ],
        });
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
      <ChannelConnectionsPage provider="shopify" />
    </QueryProvider>,
  );

describe('F-58: store row opens channel details', () => {
  it('opens the read-only details drawer, with Edit as its own action', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'bluebird-main' }));
    expect(await screen.findByText('Recent runs')).toBeTruthy();
    expect(screen.queryByText('Edit store connection · bluebird-main')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
  });
});

describe('F-57: channel history runs open their detail', () => {
  it('lists recent runs and opens a run with its counts and errors', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'bluebird-main' }));
    await user.click(await screen.findByRole('button', { name: /^Run details: Download Orders/ }));
    const dialog = await screen.findByRole('dialog', { name: /Download Orders|Run Details|Order/i });
    expect((await within(dialog).findByTestId('run-breakdown')).textContent).toBe(
      '1 imported · 1 updated from store changes · 1 failed',
    );
    expect(within(dialog).getByText('SKU not found: NOT-A-SKU')).toBeTruthy();
  });

  it('hides recent runs, and does not ask for them, without Integration Logs view', async () => {
    access.logs = false;
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'bluebird-main' }));
    expect(await screen.findByText('Channel methods')).toBeTruthy();
    expect(screen.queryByText('Recent runs')).toBeNull();
    const asked = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
    expect(asked).not.toContain('/api/integration-logs/history');
  });
});
