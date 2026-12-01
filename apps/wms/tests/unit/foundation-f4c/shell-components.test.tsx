// @vitest-environment jsdom
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const routerPush = vi.fn();
let pathname = '/orders/shipped';
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: routerPush,
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));

import { NAV_MENUS, USER_MENU_ITEMS } from '@/config/nav-config';
import { visibleMenus } from '@/config/nav-access';
import { QueryProvider } from '@/lib/query-client';
import { MegaMenuBar } from '@/components/layout/mega-menu';
import { PageHeader } from '@/components/layout/page-header';
import { ShellProvider } from '@/components/layout/shell-context';
import { GlobalSearch } from '@/components/layout/global-search';
import { NotificationItem } from '@/components/layout/notification-item';

beforeEach(() => {
  routerPush.mockReset();
  pathname = '/orders/shipped';
  window.localStorage.clear();
});

describe('MegaMenuBar', () => {
  it('renders the permission-filtered menus and marks the active trigger', async () => {
    const user = userEvent.setup();
    const menus = visibleMenus(
      NAV_MENUS,
      new Set(['fulfillment.shipment_orders.view', 'inventory.total_inventory.view']),
    );
    render(<MegaMenuBar menus={menus} dashboardHref="/dashboard" />);
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Fulfillment', 'Inventory', 'Reports']);
    await user.click(within(nav).getByRole('button', { name: 'Fulfillment' }));
    const panel = await screen.findByRole('region', { name: 'Outbound' });
    expect(
      within(panel)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/orders', '/orders/shipped']);
    expect(
      within(panel).getByRole('link', { name: 'Shipped and canceled orders' }).getAttribute('aria-current'),
    ).toBe('page');
  });
});

/** The full trail (the `ol`, shown from `md` up) and the phone-only back link before it. */
function breadcrumb(): { trail: string | null; back: { label: string | null; href: string | null } } {
  const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
  const trail = within(nav).getByRole('list');
  const back = within(nav)
    .getAllByRole('link')
    .filter((a) => !trail.contains(a));
  expect(back).toHaveLength(1);
  return {
    trail: trail.textContent,
    back: { label: back[0]?.textContent ?? null, href: back[0]?.getAttribute('href') ?? null },
  };
}

describe('PageHeader', () => {
  const orders = (title: string, extra: Partial<React.ComponentProps<typeof PageHeader>> = {}) => (
    <ShellProvider
      user={{ id: 'u', name: 'Pat', email: 'p@x.io', role: 'operator' }}
      permissions={['fulfillment.shipment_orders.view']}
    >
      <PageHeader title={title} tabs="orders" {...extra} />
    </ShellProvider>
  );

  it('filters route tabs by permission and draws no breadcrumb on a nav page', () => {
    render(
      orders('Something else', { helper: 'Helper text', actions: <button type="button">Export</button> }),
    );
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent).toBe('Something else');
    expect(h1.className).not.toContain('sr-only');
    const tabs = screen.getByRole('navigation', { name: 'orders sections' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Shipment orders', 'Shipped and canceled orders']);
    expect(
      within(tabs).getByRole('link', { name: 'Shipped and canceled orders' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('keeps one h1 for screen readers when the active tab says the title', () => {
    render(orders('Shipped and canceled orders', { primary: <button type="button">New</button> }));
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]?.className).toContain('sr-only');
    expect(screen.getByRole('button', { name: 'New' }).closest('[data-slot="page-primary"]')).not.toBeNull();
  });

  it('does not draw a strip with one tab', () => {
    render(<PageHeader title="Only" tabs={[{ href: '/orders/shipped', label: 'Only' }]} />);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).className).not.toContain('sr-only');
  });

  it('keeps a trail to the parent list on records, without section names or Home', () => {
    pathname = '/orders/abc';
    const { rerender } = render(<PageHeader title="Order" crumbLabel="SO010421" />);
    expect(breadcrumb()).toEqual({
      trail: 'Shipment ordersSO010421',
      back: { label: 'Shipment orders', href: '/orders' },
    });
    rerender(<PageHeader title="Custom" breadcrumbs={[{ label: 'A', href: '/a' }, { label: 'B' }]} />);
    expect(breadcrumb()).toEqual({ trail: 'AB', back: { label: 'A', href: '/a' } });
    // No linked parent: the nearest list in the address is the way back.
    rerender(<PageHeader title="Custom" breadcrumbs={[{ label: 'A' }, { label: 'B' }]} />);
    expect(breadcrumb()).toEqual({
      trail: 'Shipment ordersB',
      back: { label: 'Shipment orders', href: '/orders' },
    });
  });
});

describe('GlobalSearch', () => {
  it('opens on Ctrl+K, shows bold page matches and navigates', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ success: true, data: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
    render(
      <QueryProvider>
        <GlobalSearch menus={NAV_MENUS} extraPages={USER_MENU_ITEMS} />
      </QueryProvider>,
    );
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByPlaceholderText(/Search pages/);
    await user.type(input, 'wave');
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(0));
    const option = screen.getAllByRole('option').find((o) => o.textContent?.startsWith('Wave rules'));
    if (!option)
      throw new Error(
        screen
          .getAllByRole('option')
          .map((o) => o.textContent)
          .join(' / '),
      );
    expect(option.querySelector('strong')?.textContent).toBe('Wave');
    await user.click(option);
    expect(routerPush).toHaveBeenCalledWith('/jobs/wave-rules');
    expect(JSON.parse(window.localStorage.getItem('ks:recent-searches') ?? '[]')).toEqual(['wave']);
    vi.unstubAllGlobals();
  });
});

describe('NotificationItem', () => {
  it('opens and marks read', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onMarkRead = vi.fn();
    render(
      <ul>
        <NotificationItem
          notification={{
            id: 'n1',
            kind: 'wave.completed',
            title: 'Wave 101 completed',
            body: 'All orders allocated',
            href: '/jobs',
            severity: 'success',
            readAt: null,
            createdAt: '2026-11-05T10:00:00.000Z',
          }}
          onOpen={onOpen}
          onMarkRead={onMarkRead}
        />
      </ul>,
    );
    await user.click(screen.getByRole('button', { name: /^Wave 101 completeds*All orders/ }));
    await user.click(screen.getByRole('button', { name: 'Mark "Wave 101 completed" as read' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(onMarkRead).toHaveBeenCalledTimes(1);
  });
});
