import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DASHBOARD_ITEM, HEADER_ITEMS, NAV_MENUS, USER_MENU_ITEMS, type NavItem } from '@/config/nav-config';
import { PAGE_TAB_GROUPS, PAGE_TAB_GROUP_KEYS, tabGroupForPath } from '@/config/page-tabs';
import { ROUTE_PATTERNS, ROUTE_REGISTRY } from '@/config/route-registry';
import { NAV_MENUS as SEARCH_TREE } from '@/components/layout/nav-config';
import { collectPages } from '@/server/search/pages';
import { PERMISSION_KEYS } from '@/server/auth/permission-catalog';

const ROOT = process.cwd();
const allItems = (): readonly NavItem[] => [
  DASHBOARD_ITEM,
  ...NAV_MENUS.flatMap((m) => [...m.columns.flatMap((c) => c.items), ...(m.footer ? [m.footer] : [])]),
  ...USER_MENU_ITEMS,
  ...HEADER_ITEMS,
];

function pageFileExists(pattern: string): boolean {
  const segments = pattern.split('/').filter(Boolean);
  return [path.join(ROOT, 'src', 'app'), path.join(ROOT, 'src', 'app', '(app)')].some((root) =>
    fs.existsSync(path.join(root, ...segments, 'page.tsx')),
  );
}

describe('nav-config (F4.7)', () => {
  it('has the 7 Logiwa mega-menus in order', () => {
    expect(NAV_MENUS.map((m) => m.label)).toEqual([
      'Fulfillment',
      'Inventory',
      'Automation',
      'Integrations',
      'Reports',
      'Analytics',
      'Settings',
    ]);
  });

  it('mirrors the Logiwa column structure and item counts', () => {
    const shape = Object.fromEntries(
      NAV_MENUS.map((m) => [m.label, m.columns.map((c) => `${c.heading}:${c.items.length}`)]),
    );
    expect(shape).toEqual({
      Fulfillment: ['Outbound:7', 'Task management:4', 'Shipment:2'],
      Inventory: ['Inbound:3', 'Inventory:5', 'Count operations:3'],
      Automation: ['Workflows & algorithms:4'],
      Integrations: [
        'Channels and carriers:2',
        'Channel logs:4',
        'Channel monitoring:6',
        'Carrier monitoring:1',
      ],
      Reports: [
        'Orders:4',
        'Inventory:7',
        'Inventory analysis:2',
        'Logs:8',
        'Receiving:2',
        'Warehouse efficiency:1',
        'Billing:1',
      ],
      Analytics: ['Labor analytics:5', 'Operational analytics:4'],
      Settings: ['Master data:6', 'Configuration:9', 'Client setup:4', 'Company:2', 'Users:3'],
    });
  });

  it('uses only real permission keys', () => {
    const keys = new Set(PERMISSION_KEYS);
    const unknown = allItems()
      .flatMap((i) => i.permission)
      .filter((k) => !keys.has(k));
    const tabUnknown = PAGE_TAB_GROUP_KEYS.flatMap((g) =>
      PAGE_TAB_GROUPS[g].flatMap((t) => t.permission),
    ).filter((k) => !keys.has(k));
    const routeUnknown = [...ROUTE_REGISTRY.values()]
      .flatMap((r) => r.permission)
      .filter((k) => !keys.has(k));
    expect([...unknown, ...tabUnknown, ...routeUnknown]).toEqual([]);
  });

  it('only links to static, absolute routes with an owner', () => {
    for (const navItem of allItems()) {
      expect(navItem.href).toMatch(/^\/[a-z0-9/-]*$/);
      expect(navItem.owner).toMatch(/^(M\d{2}|Foundation)$/);
    }
  });

  it('lists Retailers (BETA badge retired once M11 shipped)', () => {
    const retailers = allItems().find((i) => i.href === '/organization/retailers');
    expect(retailers).toBeDefined();
    expect(retailers?.badge).toBeUndefined();
  });

  it('feeds the search walker every page with its permission', () => {
    const pages = collectPages(SEARCH_TREE);
    const hrefs = new Set(pages.map((p) => p.href));
    for (const navItem of allItems()) expect(hrefs.has(navItem.href)).toBe(true);
    expect(pages.find((p) => p.href === '/orders')?.permission).toEqual(['fulfillment.shipment_orders.view']);
    expect(pages.find((p) => p.href === '/orders')?.trail).toEqual(['Fulfillment', 'Outbound']);
  });
});

describe('page-tabs (F4.6)', () => {
  it('defines all 20 groups, each with at least two tabs', () => {
    expect(PAGE_TAB_GROUP_KEYS).toHaveLength(20);
    for (const key of PAGE_TAB_GROUP_KEYS) expect(PAGE_TAB_GROUPS[key].length).toBeGreaterThanOrEqual(2);
  });

  it('lists the wave reports in the Reports menu only', () => {
    const jobs = PAGE_TAB_GROUPS.jobs.map((t) => t.href);
    const reports = NAV_MENUS.find((m) => m.key === 'reports')?.columns.flatMap((c) => c.items) ?? [];
    for (const href of ['/jobs/wave-log', '/jobs/shortage', '/jobs/allocation-exceptions']) {
      expect(jobs).not.toContain(href);
      expect(reports.some((i) => i.href === href)).toBe(true);
    }
  });

  it('uses the nav label for a tab that has its own nav item', () => {
    const navLabel = new Map(
      NAV_MENUS.flatMap((m) => m.columns.flatMap((c) => c.items.map((i) => [i.href, i.label] as const))),
    );
    const different = PAGE_TAB_GROUP_KEYS.flatMap((key) => PAGE_TAB_GROUPS[key])
      .filter((t) => navLabel.has(t.href) && navLabel.get(t.href) !== t.label)
      .map((t) => `${t.href}: ${t.label}`);
    expect(different).toEqual([
      // Group tabs over several sub-pages.
      '/integrations/logs/methods: Channel logs',
      '/integrations/monitoring/missing-orders: Items for review',
      '/integrations/carrier-errors/label-generation: Label generation',
    ]);
  });

  it('finds the group of a tab route', () => {
    expect(tabGroupForPath('/orders/returns')).toBe('orders');
    expect(tabGroupForPath('/integrations/carrier-errors/void-label')).toBe('carrier-errors');
    expect(tabGroupForPath('/nowhere')).toBeNull();
  });
});

describe('route coverage', () => {
  it('every nav, tab and detail route resolves to a page file', () => {
    const tabRoutes = PAGE_TAB_GROUP_KEYS.flatMap((g) => PAGE_TAB_GROUPS[g].map((t) => t.href));
    const missing = [...new Set([...ROUTE_PATTERNS, ...tabRoutes])].filter((route) => !pageFileExists(route));
    expect(missing).toEqual([]);
  });

  it('every tab route is registered (so breadcrumbs resolve)', () => {
    const tabRoutes = PAGE_TAB_GROUP_KEYS.flatMap((g) => PAGE_TAB_GROUPS[g].map((t) => t.href));
    expect(tabRoutes.filter((r) => !ROUTE_REGISTRY.has(r))).toEqual([]);
  });
});
