// @vitest-environment jsdom
/**
 * DYN-13: the menus of the Ledger top bar, rendered for each role. The links, the More menu, the
 * button beside them and the account menu are the real ones, and the lists below are written out, so
 * a change to what a role is offered shows here.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LEDGER_ROLES, rightsFor, type LedgerRight, type LedgerRole } from '@/lib/permissions';

const shell = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./shell-context', () => ({ useShell: () => shell.value }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/auth-client', () => ({ signOut: vi.fn(), organization: { setActive: vi.fn() } }));
// Not menus of this app's own pages: the phone menu has its own test.
vi.mock('./mobile-nav', () => ({ MobileNav: () => null }));
vi.mock('./org-switcher', () => ({ OrgSwitcher: () => null }));
vi.mock('./ledger-switcher', () => ({ LedgerAppSwitcher: () => null }));
vi.mock('@/server/actions/collections', () => ({ markNotificationsReadAction: vi.fn() }));

const { TopBar } = await import('./top-bar');

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has neither; the menus and the link bar measure themselves with them.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  Element.prototype.scrollIntoView = () => undefined;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const navIds = (scope: string) =>
  [...document.querySelectorAll(`${scope} a[data-testid^="nav-"]`)].map((link) =>
    link.getAttribute('data-testid')!.replace('nav-', ''),
  );

/** Renders the bar for a role and reads its links, then opens More and reads those. */
const offered = async (role: LedgerRole) => {
  shell.value = {
    ...{
      rights: rightsFor(role),
      notifications: { unread: 0, items: [] },
      can: (right: LedgerRight) => rightsFor(role).includes(right),
    },
    user: { id: 'u1', name: 'Pat', email: 'pat@acme.test', image: null },
    org: { id: 'o1', name: 'Acme', slug: 'acme', logo: null },
    appUrls: { portal: 'http://p.test' },
    modules: {},
  };
  await act(async () =>
    root.render(
      <TooltipProvider>
        <TopBar />
      </TooltipProvider>,
    ),
  );
  const main = navIds('[data-testid="top-nav"]');
  const more = byTestId('nav-more');
  if (more && more.tabIndex !== -1)
    await act(
      async () => void more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
  return { main, more: navIds('[role="menu"]'), button: byTestId('topbar-new-invoice') !== null };
};

const OFFERED: Record<LedgerRole, { main: string[]; more: string[]; button: boolean }> = {
  owner: {
    main: ['home', 'invoices', 'collections', 'bills', 'expenses', 'bank', 'close'],
    more: ['customers', 'vendors', 'payments', 'journal', 'reports', 'import', 'settings'],
    button: true,
  },
  admin: {
    main: ['home', 'invoices', 'collections', 'bills', 'expenses', 'bank', 'close'],
    more: ['customers', 'vendors', 'payments', 'journal', 'reports', 'import', 'settings'],
    button: true,
  },
  bookkeeper: {
    main: ['home', 'invoices', 'collections', 'bills', 'expenses', 'bank', 'close'],
    more: ['customers', 'vendors', 'payments', 'journal', 'reports', 'import', 'settings'],
    button: true,
  },
  approver: { main: ['bills', 'expenses'], more: [], button: false },
  viewer: {
    main: ['home', 'invoices', 'collections', 'bills', 'expenses', 'bank', 'close'],
    more: ['customers', 'vendors', 'payments', 'journal', 'reports', 'import', 'settings'],
    button: false,
  },
  submitter: { main: ['expenses'], more: [], button: false },
  none: { main: [], more: [], button: false },
};

describe('the Ledger top bar', () => {
  it.each(LEDGER_ROLES)(
    'offers the role "%s" its pages and New invoice only with the right',
    async (role) => {
      expect(await offered(role)).toEqual(OFFERED[role]);
    },
  );

  it.each(LEDGER_ROLES)(
    'lists settings in the account menu for the role "%s" only with the right',
    async (role) => {
      await offered(role);
      if (document.querySelector('[role="menu"]'))
        await act(
          async () =>
            void document.activeElement?.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
            ),
        );
      await act(
        async () =>
          void byTestId('user-menu')!.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          ),
      );
      const rows = [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent);
      expect(rows).toContain('Sign out');
      expect(rows.some((row) => /settings/i.test(row ?? ''))).toBe(
        rightsFor(role).includes('settings:manage'),
      );
    },
  );
});
