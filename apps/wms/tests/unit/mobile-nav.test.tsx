// @vitest-environment jsdom
/**
 * UX-06: below 1280 px the menus fold into a drawer. The shell hands the drawer the same
 * permission filtered menus it hands the wide bar, so the drawer must offer exactly those: every
 * menu the person has, every page in the open one, and nothing the role leaves out.
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_ITEM, NAV_MENUS, type NavMenu } from '@/config/nav-config';
import { visibleMenus } from '@/config/nav-access';

const route = vi.hoisted(() => ({ pathname: '/dashboard' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { MobileNav } = await import('@/components/layout/mobile-nav');

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  route.pathname = '/dashboard';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (menus: readonly NavMenu[]) =>
  act(async () => root.render(<MobileNav menus={menus} dashboardHref={DASHBOARD_ITEM.href} />));
const open = async (menus: readonly NavMenu[]) => {
  await render(menus);
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Open navigation"]')!.click());
};
const drawer = () => document.querySelector('nav[aria-label="Main navigation"]');
const menuLabels = () => [...drawer()!.querySelectorAll('h3 button')].map((button) => button.textContent);
const links = () =>
  [...drawer()!.querySelectorAll('a')].map((link) => link.getAttribute('href')).filter((href) => href);
const hrefsOf = (menu: NavMenu) => menu.columns.flatMap((column) => column.items.map((entry) => entry.href));
const everything = new Set(
  NAV_MENUS.flatMap((menu) => menu.columns.flatMap((column) => column.items.flatMap((e) => e.permission))),
);

describe('the WMS phone drawer', () => {
  it('offers a person with every permission every menu', async () => {
    const menus = visibleMenus(NAV_MENUS, everything);
    await open(menus);
    expect(menuLabels()).toEqual(menus.map((menu) => menu.label));
    expect(links()).toContain(DASHBOARD_ITEM.href);
  });

  it('offers a person with one permission only the menu that holds its pages', async () => {
    const first = NAV_MENUS.flatMap((menu) => menu.columns.flatMap((column) => column.items)).find(
      (entry) => entry.permission.length === 1,
    )!;
    const menus = visibleMenus(NAV_MENUS, new Set(first.permission));
    expect(menus.length).toBeLessThan(visibleMenus(NAV_MENUS, everything).length);
    await open(menus);
    expect(menuLabels()).toEqual(menus.map((menu) => menu.label));
  });

  it('opens the menu of the page the person is on and lists only its allowed pages', async () => {
    const full = visibleMenus(NAV_MENUS, everything)[0]!;
    const some = new Set(full.columns[0]!.items[0]!.permission);
    const menus = visibleMenus(NAV_MENUS, some);
    const menu = menus.find((candidate) => candidate.key === full.key)!;
    route.pathname = hrefsOf(menu)[0]!.split('?')[0]!;
    await open(menus);
    const shown = links().filter((href) => href !== DASHBOARD_ITEM.href);
    expect(shown).toEqual(hrefsOf(menu));
    const hidden = hrefsOf(full).filter((href) => !hrefsOf(menu).includes(href));
    expect(hidden.length).toBeGreaterThan(0);
    for (const href of hidden) expect(shown).not.toContain(href);
  });

  it('closes when the person goes to another page', async () => {
    const menus = visibleMenus(NAV_MENUS, everything);
    await open(menus);
    expect(drawer()).toBeTruthy();
    route.pathname = '/somewhere-else';
    await render(menus);
    expect(drawer()).toBeNull();
  });
});
