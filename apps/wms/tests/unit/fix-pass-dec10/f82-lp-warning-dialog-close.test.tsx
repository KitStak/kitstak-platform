// @vitest-environment jsdom
/**
 * F-82: the "Move all off LP" dialog keeps its title and text while it closes. jsdom has no exit
 * animation, so the dialog is stubbed to stay mounted and show its props after `open` goes false.
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/inventory',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/inventory/destination-picker', () => ({
  DestinationPicker: ({ onChange }: { readonly onChange: (v: { kind: 'lp'; id: string }) => void }) => (
    <button type="button" onClick={() => onChange({ kind: 'lp', id: 'lp-9' })}>
      Pick LP000999
    </button>
  ),
}));

vi.mock('@/components/inventory/inventory-form-kit', async (importActual) => ({
  ...(await importActual<typeof import('@/components/inventory/inventory-form-kit')>()),
  usePlacementCheck: () => ({ check: null, checking: false, failed: false, retry: () => undefined }),
}));

vi.mock('@/components/ui/confirm-dialog', () => ({
  ConfirmDialog: (props: {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly title: React.ReactNode;
    readonly description?: React.ReactNode;
    readonly confirmLabel?: string;
    readonly cancelLabel?: string;
  }) =>
    props.confirmLabel === 'Yes, move it all' ? (
      <section data-testid="lp-confirm" data-open={String(props.open)}>
        <h2 data-testid="lp-confirm-title">{props.title}</h2>
        <p data-testid="lp-confirm-description">{props.description}</p>
        {props.open ? (
          <button type="button" onClick={() => props.onOpenChange(false)}>
            {props.cancelLabel}
          </button>
        ) : null}
      </section>
    ) : null,
}));

import { QueryProvider } from '@/lib/query-client';
import { TransferProductDrawer } from '@/components/inventory/transfer-product-drawer';
import type { BucketRow } from '@/components/inventory/by-location-types';

const row = {
  id: 'b1',
  version: 1,
  imageUrl: null,
  productId: 'p1',
  clientId: 'c1',
  client: 'Acme',
  sku: 'MLT-WIDGET-01',
  barcode: '',
  productName: 'Widget',
  unitsPerPack: 1,
  totalPackQty: 10,
  allocatedPackQty: 0,
  allocatedQty: 0,
  freePackQty: 10,
  freeQty: 10,
  packType: 'Each',
  uomPackType: 'Each',
  totalQty: 10,
  damagedQty: 0,
  lotNumber: null,
  lpNumber: 'LP000123',
  expiryDate: null,
  warehouseId: 'w1',
  warehouse: 'Main',
  warehouseCode: 'MAIN',
  locationId: 'l1',
  location: 'A-01-01',
  status: 'Stock',
  damageReason: null,
  countLockPlan: null,
} as unknown as BucketRow;

describe('F-82 LP warning dialog while it closes', () => {
  it('keeps the title and text after Go back', async () => {
    const user = userEvent.setup();
    render(
      <QueryProvider>
        <TransferProductDrawer rows={[row]} onClose={() => {}} onDone={() => {}} />
      </QueryProvider>,
    );
    await user.click(await screen.findByRole('button', { name: /^All / }));
    await user.click(screen.getByRole('button', { name: 'Pick LP000999' }));
    const transfer = screen.getByRole('button', { name: 'Transfer' });
    await waitFor(() => expect((transfer as HTMLButtonElement).disabled).toBe(false));
    await user.click(transfer);

    const dialog = await screen.findByTestId('lp-confirm');
    await waitFor(() => expect(dialog.dataset.open).toBe('true'));
    const title = 'Move all of MLT-WIDGET-01 off LP LP000123?';
    expect(screen.getByTestId('lp-confirm-title').textContent).toBe(title);

    await user.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.getByTestId('lp-confirm').dataset.open).toBe('false'));
    expect(screen.getByTestId('lp-confirm-title').textContent).toBe(title);
    expect(screen.getByTestId('lp-confirm-description').textContent).toMatch(/left empty at A-01-01/);
  });
});
