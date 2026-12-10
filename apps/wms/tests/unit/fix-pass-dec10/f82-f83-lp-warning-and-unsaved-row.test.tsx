// @vitest-environment jsdom
/**
 * F-82: Transfer Product warns before it takes all of a row off its LP, and says which LP is empty.
 * F-83: a half-filled replenishment row asks with the app's unsaved-changes dialog before it is
 * dropped, instead of leaving only the browser's "Leave site?" prompt.
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/products/new',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/products/wizard/context', () => ({
  useProductWizard: () => ({ options: { warehouses: [{ value: 'wh-1', label: 'MLT1 - Memphis' }] } }),
}));

import { ReplenishmentModal } from '@/components/products/wizard/advanced-modals';
import { emptiedLpsMessage, lpEmptyWarning } from '@/components/inventory/transfer-product-drawer';
import { UNSAVED_TITLE } from '@/components/ui/unsaved-changes';

describe('F-82 LP warning on Transfer Product', () => {
  const row = { lpNumber: 'LP000123', sku: 'MLT-WIDGET-01', location: 'A-01-01', totalPackQty: 10 };

  it('asks before the whole row leaves its LP', () => {
    expect(lpEmptyWarning(row, 10)?.title).toBe('Move all of MLT-WIDGET-01 off LP LP000123?');
    expect(lpEmptyWarning(row, 10)?.description).toMatch(/left empty at A-01-01/);
  });

  it('does not ask for part of the row or a row without an LP', () => {
    expect(lpEmptyWarning(row, 4)).toBeNull();
    expect(lpEmptyWarning(row, null)).toBeNull();
    expect(lpEmptyWarning({ ...row, lpNumber: null }, 10)).toBeNull();
  });

  it('names the emptied LPs after the move', () => {
    expect(emptiedLpsMessage(['LP000123'])).toBe('LP LP000123 is now empty.');
    expect(emptiedLpsMessage(['LP1', 'LP2'])).toBe('LPs LP1, LP2 are now empty.');
    expect(emptiedLpsMessage([])).toBe('');
  });
});

describe('F-83 half-added replenishment row', () => {
  const draft = { warehouseIds: [] as string[], minLevel: null, maxLevel: null };

  function Harness({ onClosed }: { readonly onClosed: () => void }) {
    const [open, setOpen] = React.useState(true);
    return (
      <ReplenishmentModal
        open={open}
        initial={draft}
        editing={false}
        takenWarehouseIds={new Set()}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) onClosed();
        }}
        onSave={() => undefined}
      />
    );
  }

  it('shows the unsaved-changes dialog when a half-filled row is cancelled, and Stay keeps it', async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    render(<Harness onClosed={onClosed} />);
    await user.type(screen.getByLabelText('Min level'), '5');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
    expect(screen.getByText(/This row is not added yet/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect(screen.queryByText(UNSAVED_TITLE)).toBeNull());
    expect(onClosed).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Min level') as HTMLInputElement).value).toBe('5');

    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Discard row' }));
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
  });

  it('closes at once when nothing was entered', async () => {
    const user = userEvent.setup();
    const onClosed = vi.fn();
    render(<Harness onClosed={onClosed} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(UNSAVED_TITLE)).toBeNull();
  });
});
