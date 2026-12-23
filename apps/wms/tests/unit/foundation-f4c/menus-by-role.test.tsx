// @vitest-environment jsdom
/**
 * DYN-13: the warehouse menus, rendered for each role a warehouse starts with, with that role's real
 * permissions. An admin is offered every page. The pages a role is not offered are
 * written out: a change to what a role is offered shows here.
 */
import '../foundation-f4a/dom-shims';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));

import { MegaMenuBar } from '@/components/layout/mega-menu';
import { visibleMenus } from '@/config/nav-access';
import { NAV_MENUS } from '@/config/nav-config';
import { DEFAULT_ROLE_PERMISSIONS, DEFAULT_ROLES } from '@/server/auth/permission-catalog';
import { CLIENT_ROLE_PERMISSIONS } from '@/server/db/seed/access';

const ROLES: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(DEFAULT_ROLES.map((role) => [role.key, DEFAULT_ROLE_PERMISSIONS[role.key]])),
  client: CLIENT_ROLE_PERMISSIONS,
};

/** Every menu of the bar with the pages it opens, read from the rendered panels. */
async function offered(role: string): Promise<Record<string, string[]>> {
  const user = userEvent.setup();
  render(<MegaMenuBar menus={visibleMenus(NAV_MENUS, new Set(ROLES[role]))} dashboardHref="/dashboard" />);
  const nav = screen.getByRole('navigation', { name: 'Main navigation' });
  const out: Record<string, string[]> = {};
  for (const trigger of within(nav).queryAllByRole('button')) {
    await user.click(trigger);
    const panel = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    out[trigger.textContent!] = [...panel.querySelectorAll('a')].map((link) => link.getAttribute('href')!);
    await user.keyboard('{Escape}');
  }
  return out;
}

/** The pages each role is not offered, by menu. 'all': the menu itself is not there. */
const NOT_OFFERED: Readonly<Record<string, Readonly<Record<string, 'all' | readonly string[]>>>> = {
  admin: {},
  manager: {},
  operator: {
    Integrations: ['/integrations/channels', '/integrations/carriers'],
    Reports: ['/reports/billing-lines'],
    Settings: [
      '/organization/vendors',
      '/settings/printouts',
      '/settings/data-setup/code-generation',
      '/settings/job-types',
      '/settings/screen-configuration',
      '/clients',
      '/billing',
      '/billing/reports',
      '/billing/vas',
      '/settings/company',
      '/settings/apps',
      '/settings/users',
      '/settings/roles',
      '/settings/audit',
    ],
  },
  viewer: {
    Integrations: ['/integrations/channels', '/integrations/carriers'],
    Settings: [
      '/organization/vendors',
      '/settings/printouts',
      '/settings/data-setup/code-generation',
      '/settings/job-types',
      '/settings/screen-configuration',
      '/clients',
      '/settings/company',
      '/settings/apps',
      '/settings/users',
      '/settings/roles',
      '/settings/audit',
    ],
  },
  client: {
    Automation: 'all',
    Integrations: 'all',
    Reports: ['/reports/location-utilization', '/integrations/logs/history', '/reports/billing-lines'],
    Analytics: 'all',
    Settings: 'all',
  },
};

describe('the warehouse menus by role', () => {
  it('writes out every role, and only pages the menus have', () => {
    expect(Object.keys(NOT_OFFERED)).toEqual(Object.keys(ROLES));
    const pages = new Set(
      NAV_MENUS.flatMap((menu) => menu.columns.flatMap((column) => column.items.map((item) => item.href))),
    );
    for (const left of Object.values(NOT_OFFERED))
      for (const list of Object.values(left))
        if (list !== 'all') for (const page of list) expect(pages).toContain(page);
  });

  it.each(Object.keys(ROLES))('offers a %s the pages of the role', async (role) => {
    const left = NOT_OFFERED[role]!;
    const expected = NAV_MENUS.filter((menu) => left[menu.label] !== 'all').map((menu) => {
      const footer = menu.footer ? [menu.footer.href] : [];
      const pages = [...menu.columns.flatMap((column) => column.items.map((item) => item.href)), ...footer];
      return [menu.label, pages.filter((page) => !left[menu.label]?.includes(page))];
    });
    expect(await offered(role)).toEqual(Object.fromEntries(expected));
  });
});
