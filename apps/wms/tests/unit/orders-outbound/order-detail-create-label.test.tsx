// @vitest-environment jsdom
/**
 * F-34 follow-up: the order page's Other actions menu offers Create label, on the same
 * `/api/orders/bulk/labels` path, permission and eligibility rule as Shipment orders > Label.
 */
import '../foundation-f4a/dom-shims';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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

const runLabels = vi.fn(async () => ({ succeeded: ['o1'], failed: [], fileIds: [] as string[] }));
vi.mock('@/components/orders/orders-client', async (importActual) => ({
  ...(await importActual<typeof import('@/components/orders/orders-client')>()),
  runLabels: (...args: unknown[]) => runLabels(...(args as [])),
}));

import { OrderActionsMenu } from '@/components/orders/detail/order-detail-rail';
import { ORDER_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import { NO_PERMISSION } from '@/components/orders/use-order-permissions';
import { QueryProvider } from '@/lib/query-client';
import type { OrderDetail } from '@/components/orders/orders-client';

const LABEL_RULE = 'Labels can be created for open, ready-to-pick or packed orders with no active label.';

function detail(status: string, activeLabel = false): OrderDetail {
  return {
    order: { id: 'o1', code: 'SO000002', status, version: 1, clientId: 'c', warehouseId: 'w', jobId: 'j1' },
    actions: {},
    shipments: activeLabel ? [{ id: 's1', labelStatus: 'Active', labelType: 'Shipping Label' }] : [],
    hasActiveTask: false,
    lines: [],
    jobs: [{ id: 'j1', code: 'JB1', jobType: 'Web', status: 'Completed' }],
    tags: [],
  } as unknown as OrderDetail;
}

async function openMenu(d: OrderDetail, onChanged = vi.fn()) {
  const user = userEvent.setup();
  render(
    <QueryProvider>
      <OrderActionsMenu detail={d} onChanged={onChanged} />
    </QueryProvider>,
  );
  await user.click(screen.getByRole('button', { name: /Other actions/ }));
  return { user, item: await screen.findByRole('menuitem', { name: /Create label/ }) };
}

beforeEach(() => {
  granted = new Set([ORDER_PERMISSIONS.createLabel, ORDER_PERMISSIONS.ship]);
  runLabels.mockClear();
});

describe('Create label on the order page (F-34)', () => {
  it('buys a label for a Ready to Ship order with none, through the bulk labels path', async () => {
    const onChanged = vi.fn();
    const { user, item } = await openMenu(detail('Ready to Ship'), onChanged);
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
    await user.click(item);
    expect(runLabels).toHaveBeenCalledWith('create', ['o1']);
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('is disabled with the list reason when the order already has an active label or has shipped', async () => {
    for (const d of [detail('Ready to Ship', true), detail('Shipped')]) {
      const { item } = await openMenu(d);
      expect(item.getAttribute('aria-disabled')).toBe('true');
      expect(item.textContent).toContain(LABEL_RULE);
      cleanup();
    }
  });

  it('is disabled without the create label permission', async () => {
    granted = new Set([ORDER_PERMISSIONS.ship]);
    const { item } = await openMenu(detail('Ready to Ship'));
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.textContent).toContain(NO_PERMISSION);
  });
});
