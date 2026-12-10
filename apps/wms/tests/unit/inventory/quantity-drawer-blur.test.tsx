// @vitest-environment jsdom
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/inventory',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/inventory/inventory-shared', async (importActual) => ({
  ...(await importActual<typeof import('@/components/inventory/inventory-shared')>()),
  useInventoryReasons: () => ({
    adjustmentReasons: [{ id: 'r1', name: 'Damaged', direction: 'both' }],
    damageReasons: [],
    mandatoryReason: { w1: true },
  }),
}));

vi.mock('@/components/inventory/inventory-dates', () => ({
  useInventoryDates: () => ({
    calendar: (v: string | null) => v ?? '',
    instantDate: (v: string | null) => v ?? '',
  }),
}));

import { QueryProvider } from '@/lib/query-client';
import { QuantityDrawer, blurValidates } from '@/components/inventory/quantity-drawer';
import type { BucketRow } from '@/components/inventory/by-location-types';

const row = {
  id: 'b1',
  version: 1,
  imageUrl: null,
  productId: 'p1',
  clientId: 'c1',
  client: 'Acme',
  sku: 'SKU-1',
  barcode: '',
  productName: 'Widget',
  unitsPerPack: 1,
  totalPackQty: 20,
  allocatedPackQty: 0,
  allocatedQty: 0,
  freePackQty: 20,
  freeQty: 20,
  packType: 'Each',
  uomPackType: 'Each',
  totalQty: 20,
  damagedQty: 0,
  lotNumber: null,
  expiryDate: null,
  warehouseId: 'w1',
  warehouse: 'Main',
  warehouseCode: 'MAIN',
  locationId: 'l1',
  location: 'A-01',
  status: 'Stock',
  damageReason: null,
  countLockPlan: null,
} as unknown as BucketRow;

function renderRemove() {
  return render(
    <QueryProvider>
      <QuantityDrawer row={row} mode="remove" onClose={() => {}} onDone={() => {}} />
    </QueryProvider>,
  );
}

describe('blurValidates', () => {
  it('skips blur validation only for an empty, never-edited quantity', () => {
    expect(blurValidates(null, false)).toBe(false);
    expect(blurValidates(null, true)).toBe(true);
    expect(blurValidates(0, false)).toBe(true);
    expect(blurValidates(5, true)).toBe(true);
  });
});

describe('Remove Inventory drawer', () => {
  it('does not flag the quantity when the reason dropdown is opened first', async () => {
    const user = userEvent.setup();
    renderRemove();
    const qty = await screen.findByPlaceholderText('Enter quantity to remove');
    qty.focus();
    await user.click(screen.getByRole('combobox', { name: 'Adjustment reason' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Quantity to Remove is required')).toBeNull();
  });

  it('still flags the quantity after it was typed and cleared', async () => {
    const user = userEvent.setup();
    renderRemove();
    const qty = await screen.findByPlaceholderText('Enter quantity to remove');
    await user.type(qty, '3');
    await user.clear(qty);
    await user.click(screen.getByRole('combobox', { name: 'Adjustment reason' }));
    await waitFor(() => expect(screen.getByText('Quantity to Remove is required')).toBeTruthy());
  });
});
