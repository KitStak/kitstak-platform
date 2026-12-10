// @vitest-environment jsdom
/**
 * F-85: the order page's Summary shows Pick Short / Pack Short with the Shipment orders pill and
 * labels, and offers the list's Resolve action (same bulk path, permission and confirm copy).
 */
import '../foundation-f4a/dom-shims';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/orders/SO000002',
  useSearchParams: () => new URLSearchParams(),
}));

let granted = new Set<string>();
vi.mock('@/components/orders/use-order-permissions', async (importActual) => {
  const actual = await importActual<typeof import('@/components/orders/use-order-permissions')>();
  return { ...actual, useOrderPermissions: () => actual.permissionGate(granted, true) };
});

const runBulk = vi.fn(async () => ({ succeeded: ['o1'], failed: [] }));
vi.mock('@/components/orders/orders-client', async (importActual) => ({
  ...(await importActual<typeof import('@/components/orders/orders-client')>()),
  runBulk: (...args: unknown[]) => runBulk(...(args as [])),
}));

import { SummaryCard } from '@/components/orders/detail/order-detail-rail';
import { ORDER_BULK_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import { NO_PERMISSION } from '@/components/orders/use-order-permissions';
import { QueryProvider } from '@/lib/query-client';
import type { OrderDetail } from '@/components/orders/orders-client';

function detail(pickShortStatus: string, packShortStatus = 'None'): OrderDetail {
  return {
    order: {
      id: 'o1',
      code: 'SO000002',
      status: 'Ready to Pack',
      version: 1,
      clientId: 'c',
      warehouseId: 'w',
      jobId: 'j1',
      pickShortStatus,
      packShortStatus,
      updatedAt: '2026-12-01T10:00:00.000Z',
      discount: 0,
    },
    actions: {},
    shipments: [],
    hasActiveTask: false,
    lines: [],
    jobs: [],
    backOrders: [],
    tags: [],
  } as unknown as OrderDetail;
}

function renderSummary(d: OrderDetail, onChanged = vi.fn()) {
  render(
    <QueryProvider>
      <SummaryCard detail={d} onChanged={onChanged} />
    </QueryProvider>,
  );
  return onChanged;
}

const rowOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;

beforeEach(() => {
  granted = new Set([
    ORDER_BULK_PERMISSIONS['resolve-pick-short'],
    ORDER_BULK_PERMISSIONS['resolve-pack-short'],
  ]);
  runBulk.mockClear();
});

describe('Pick / pack short on the order page (F-85)', () => {
  it('shows both statuses with the list labels', () => {
    renderSummary(detail('Open', 'Resolved'));
    expect(within(rowOf('Pick short')).getByText('Open')).toBeTruthy();
    expect(within(rowOf('Pack short')).getByText('Resolved')).toBeTruthy();
    // Only the Open one can be resolved.
    expect(within(rowOf('Pick short')).getByRole('button', { name: /Resolve pick short/ })).toBeTruthy();
    expect(within(rowOf('Pack short')).queryByRole('button')).toBeNull();
  });

  it('shows None on an order that never had a short, with no Resolve action', () => {
    renderSummary(detail('None'));
    expect(within(rowOf('Pick short')).getByText('None')).toBeTruthy();
    expect(within(rowOf('Pack short')).getByText('None')).toBeTruthy();
    expect(within(rowOf('Pick short')).queryByRole('button')).toBeNull();
    expect(within(rowOf('Pack short')).queryByRole('button')).toBeNull();
  });

  it('resolves through the Shipment orders bulk action after the same confirm', async () => {
    const user = userEvent.setup();
    const onChanged = renderSummary(detail('Open'));
    await user.click(screen.getByRole('button', { name: /Resolve pick short/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Resolve pick short for this order?')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'The pick short is marked Resolved on the order and its short picking tasks. Quantities, allocations and the order status do not change.',
      ),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Resolve' }));
    expect(runBulk).toHaveBeenCalledWith('resolve-pick-short', { ids: ['o1'] });
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('is disabled without the resolve permission', async () => {
    granted = new Set();
    renderSummary(detail('Open'));
    const button = screen.getByRole('button', { name: /Resolve pick short/ });
    expect(button.hasAttribute('disabled')).toBe(true);
    const user = userEvent.setup();
    await user.hover(button.parentElement as HTMLElement);
    expect((await screen.findAllByText(NO_PERMISSION)).length).toBeGreaterThan(0);
  });
});
