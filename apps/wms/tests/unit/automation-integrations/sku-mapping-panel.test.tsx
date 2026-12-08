// @vitest-environment jsdom
/**
 * F-64: the SKU mapping tab of the store connection drawer lists this store's SKUs with the
 * KitStak product each one maps to, and links to Product listings filtered to the store.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

let canMap = false;
let lastQuery: Record<string, unknown> | undefined;
let rows: Record<string, unknown>[] = [];

vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: (_key: unknown, _path: string, opts?: { query?: Record<string, unknown> }) => {
    lastQuery = opts?.query;
    return { data: { data: rows, meta: { total: rows.length } }, isPending: false, isError: false };
  },
}));
vi.mock('@/lib/permissions-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/permissions-client')>()),
  useCan: () => ({ allowed: canMap, isLoading: false }),
}));

import { SkuMappingPanel } from '@/components/integrations/channels/sku-mapping-panel';
import { QueryProvider } from '@/lib/query-client';

const listing = (sellerSku: string, productSku: string | null) => ({
  id: `l-${sellerSku}`,
  sellerSku,
  name: `${sellerSku} title`,
  productId: productSku ? `p-${productSku}` : null,
  productSku,
  version: 1,
});

const renderPanel = () =>
  render(
    <QueryProvider>
      <SkuMappingPanel connectionId="conn-1" clientId="client-1" />
    </QueryProvider>,
  );

describe('SKU mapping panel', () => {
  it('asks for this store’s unmapped listings and names each store SKU', () => {
    canMap = false;
    rows = [listing('GLOW-SERUM-30ML', null)];
    renderPanel();
    expect(lastQuery).toMatchObject({ 'f.channelConnectionId': 'in:conn-1', link: 'unlinked' });
    expect(screen.getByText('GLOW-SERUM-30ML')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('Not mapped')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open in Product listings' });
    expect(link.getAttribute('href')).toContain('f.channelConnectionId=in:conn-1');
  });

  it('shows the mapped KitStak SKU, and a product picker for users who can map', () => {
    canMap = false;
    rows = [listing('GLOW-SERUM-30ML', 'MLT-WIDGET-01')];
    const { unmount } = renderPanel();
    expect(screen.getByText('MLT-WIDGET-01')).toBeTruthy();
    unmount();
    canMap = true;
    renderPanel();
    expect(screen.getByLabelText('KitStak product for GLOW-SERUM-30ML')).toBeTruthy();
  });
});
