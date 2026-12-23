// @vitest-environment jsdom
/**
 * UX-04: the page search, the go to keys and the shortcut sheet offer a person only the pages their
 * permissions and add-on apps give them, by the same filter as the menus. Rendered per role.
 */
import './foundation-f4a/dom-shims';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_ROLE_PERMISSIONS, DEFAULT_ROLES, PERMISSION_KEYS } from '@kitstak/db/wms-permission-catalog';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));

import { DASHBOARD_ITEM, HEADER_ITEMS, NAV_MENUS, USER_MENU_ITEMS } from '@/config/nav-config';
import { isAllowed, visibleMenus } from '@/config/nav-access';
import { gotoShortcutsFor, gotoTarget } from '@/components/layout/goto-shortcuts';
import { GOTO_SHORTCUTS } from '@/components/layout/help-content';
import { HelpMenu } from '@/components/layout/help-menu';
import { flattenPages } from '@/components/layout/search-utils';
import { QueryProvider } from '@/lib/query-client';

/** The two lists the top bar builds for a person (`TopBar` in app-shell.tsx). */
function shellPages(permissions: readonly string[], apps: readonly string[] | null = null) {
  const granted = new Set(permissions);
  return {
    menus: visibleMenus(NAV_MENUS, granted, apps ? new Set(apps) : null),
    extra: [DASHBOARD_ITEM, ...USER_MENU_ITEMS, ...HEADER_ITEMS].filter((page) =>
      isAllowed(page.permission, granted),
    ),
  };
}
const keysFor = (permissions: readonly string[]) => {
  const { menus, extra } = shellPages(permissions);
  return gotoShortcutsFor(menus, extra);
};

/** What each page needs, from the navigation list itself. */
const needs = new Map<string, readonly string[]>();
for (const menu of NAV_MENUS)
  for (const page of [
    ...menu.columns.flatMap((column) => column.items),
    ...(menu.footer ? [menu.footer] : []),
  ])
    needs.set(page.href, page.permission);
for (const page of [DASHBOARD_ITEM, ...USER_MENU_ITEMS, ...HEADER_ITEMS])
  needs.set(page.href, page.permission);

beforeEach(() => {
  push.mockReset();
  cleanup();
});

describe('go to keys by permission (UX-04)', () => {
  it('names a page of the navigation for every key', () => {
    for (const shortcut of GOTO_SHORTCUTS) expect(needs.has(shortcut.href), shortcut.href).toBe(true);
  });

  it('gives an admin every key', () => {
    expect(keysFor(PERMISSION_KEYS)).toEqual(GOTO_SHORTCUTS);
  });

  it('gives a person with no permission the Dashboard key only', () => {
    expect(keysFor([]).map((shortcut) => shortcut.href)).toEqual(['/dashboard']);
  });

  it('takes away exactly the keys whose permission is missing', () => {
    for (const { href, key } of GOTO_SHORTCUTS) {
      const required = needs.get(href)!;
      if (required.length === 0) continue;
      const without = keysFor(PERMISSION_KEYS.filter((permission) => !required.includes(permission)));
      expect(gotoTarget(key, without), href).toBeNull();
      expect(gotoTarget(key, keysFor(required)), href).toBe(href);
    }
  });

  it('lists in the page search exactly the pages the role may open', () => {
    for (const { key } of DEFAULT_ROLES) {
      const granted = new Set(DEFAULT_ROLE_PERMISSIONS[key]);
      const { menus, extra } = shellPages([...granted]);
      const offered = flattenPages(menus, extra).map((page) => page.href);
      for (const [href, required] of needs)
        if (!isAllowed(required, granted)) expect(offered, `${key} ${href}`).not.toContain(href);
      for (const shortcut of gotoShortcutsFor(menus, extra)) expect(offered).toContain(shortcut.href);
    }
  });

  it('leaves the pages of a switched off add-on out of the page search', () => {
    const { menus, extra } = shellPages(PERMISSION_KEYS, []);
    const offered = flattenPages(menus, extra).map((page) => page.href);
    expect(offered.filter((href) => href.startsWith('/analytics/labor/'))).toEqual([]);
  });
});

describe('the shortcut sheet and the key handler, rendered per role (UX-04)', () => {
  const open = async (permissions: readonly string[]) => {
    const user = userEvent.setup();
    render(
      <QueryProvider>
        <HelpMenu goto={keysFor(permissions)} />
      </QueryProvider>,
    );
    return user;
  };
  const roles = [
    ...DEFAULT_ROLES.map((role) => [role.key, DEFAULT_ROLE_PERMISSIONS[role.key]] as const),
    ['orders only', ['fulfillment.shipment_orders.view']] as const,
    ['no permission', [] as readonly string[]] as const,
  ];

  it.each(roles)('%s: a key opens its page only when the role has it', async (_name, permissions) => {
    const user = await open(permissions);
    const allowed = new Set(keysFor(permissions).map((shortcut) => shortcut.key));
    for (const { key, href } of GOTO_SHORTCUTS) {
      push.mockReset();
      await user.keyboard(`g${key}`);
      if (allowed.has(key)) expect(push, href).toHaveBeenCalledWith(href);
      else expect(push, href).not.toHaveBeenCalled();
    }
  });

  it.each(roles)('%s: the sheet lists the same keys', async (_name, permissions) => {
    const user = await open(permissions);
    await user.keyboard('?');
    const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    const listed = within(sheet)
      .getAllByRole('listitem')
      .map((row) => row.textContent ?? '');
    const has = (description: string) => listed.some((row) => row.startsWith(description));
    const allowed = keysFor(permissions);
    for (const shortcut of GOTO_SHORTCUTS)
      expect(has(shortcut.description), shortcut.description).toBe(allowed.includes(shortcut));
  });
});
