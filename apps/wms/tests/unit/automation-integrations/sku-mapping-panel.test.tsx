// @vitest-environment jsdom
/**
 * F-64: the SKU mapping tab of the store connection drawer lists this store's SKUs with the
 * KitStak product each one maps to, and links to Product listings filtered to the store. A store
 * with no listings yet says products must be downloaded first and offers Download products.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let granted = new Set<string>();
let queries: Record<string, unknown>[] = [];
let rows: Record<string, unknown>[] = [];
const refetch = vi.fn();
const apiRequest = vi.fn();

vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: (_key: unknown, _path: string, opts?: { query?: Record<string, unknown> }) => {
    queries.push(opts?.query ?? {});
    return { data: { data: rows, meta: { total: rows.length } }, isPending: false, isError: false, refetch };
  },
}));
vi.mock('@/lib/permissions-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/permissions-client')>()),
  useCan: (p: string | readonly string[]) => ({
    allowed: (typeof p === 'string' ? [p] : p).some((x) => granted.has(x)),
    isLoading: false,
  }),
}));
vi.mock('@/lib/api-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/api-client')>()),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

import { SkuMappingPanel } from '@/components/integrations/channels/sku-mapping-panel';
import { QueryProvider } from '@/lib/query-client';

const MAP = 'settings.product_listing.search_a_product';
const RUN = 'integrations.integrations.edit_setup';

const listing = (sellerSku: string, productSku: string | null) => ({
  id: `l-${sellerSku}`,
  sellerSku,
  name: `${sellerSku} title`,
  productId: productSku ? `p-${productSku}` : null,
  productSku,
  version: 1,
});

const renderPanel = (downloadProductsMethodId: string | null = 'm-dp') =>
  render(
    <QueryProvider>
      <SkuMappingPanel
        connectionId="conn-1"
        clientId="client-1"
        downloadProductsMethodId={downloadProductsMethodId}
      />
    </QueryProvider>,
  );

beforeEach(() => {
  granted = new Set();
  queries = [];
  rows = [];
  apiRequest.mockResolvedValue({
    data: { status: 'Successful', success: 3, error: 0, total: 3, message: null },
  });
});

describe('SKU mapping panel', () => {
  it('asks for this store’s unmapped listings and names each store SKU', () => {
    rows = [listing('GLOW-SERUM-30ML', null)];
    renderPanel();
    expect(queries).toContainEqual(
      expect.objectContaining({ 'f.channelConnectionId': 'in:conn-1', link: 'unlinked' }),
    );
    expect(screen.getByText('GLOW-SERUM-30ML')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('Not mapped')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open in Product listings' });
    expect(link.getAttribute('href')).toContain('f.channelConnectionId=in:conn-1');
  });

  it('shows the mapped KitStak SKU, and a product picker for users who can map', () => {
    rows = [listing('GLOW-SERUM-30ML', 'MLT-WIDGET-01')];
    const { unmount } = renderPanel();
    expect(screen.getByText('MLT-WIDGET-01')).toBeTruthy();
    unmount();
    granted = new Set([MAP]);
    renderPanel();
    expect(screen.getByLabelText('KitStak product for GLOW-SERUM-30ML')).toBeTruthy();
  });

  it('says products must be downloaded first when the store has no listings', () => {
    renderPanel();
    expect(screen.getByText('Download products first')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download products' })).toBeNull();
  });

  it('starts the store’s Download Products run for users who can run methods', async () => {
    granted = new Set([RUN]);
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Download products' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest.mock.calls[0]?.[0]).toBe('/api/integration-logs/methods/m-dp/run');
    expect(apiRequest.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  it('hides Download products when the store has no Download Products method', () => {
    granted = new Set([RUN]);
    renderPanel(null);
    expect(screen.getByText('Download products first')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download products' })).toBeNull();
  });
});
