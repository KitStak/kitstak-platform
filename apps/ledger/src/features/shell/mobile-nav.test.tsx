// @vitest-environment jsdom
/**
 * UX-06: on a phone the navigation folds into a sheet. It has to offer the same pages the wide
 * top nav offers this person, no more and no fewer, and close when a page is picked.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { NAV, navFor } from '@/lib/nav';
import { rightsFor, type LedgerRight, type LedgerRole } from '@/lib/permissions';

const shell = vi.hoisted(() => ({ value: {} as Record<string, unknown>, pathname: '/' }));
vi.mock('./shell-context', () => ({ useShell: () => shell.value }));
vi.mock('next/navigation', () => ({ usePathname: () => shell.pathname }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { MobileNav } = await import('./mobile-nav');

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no ResizeObserver; the sheet's close button measures itself with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  shell.pathname = '/';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = () =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <MobileNav />
      </TooltipProvider>,
    ),
  );
const trigger = () => document.querySelector<HTMLElement>('[data-testid="mobile-nav-trigger"]');
const openSheet = async () => {
  await render();
  await act(async () => trigger()!.click());
};
/** The pages the open sheet offers, in order. */
const offered = () =>
  [...document.querySelectorAll('[data-testid="mobile-nav"] a[data-testid^="mobile-nav-"]')].map((link) =>
    link.getAttribute('data-testid')!.replace('mobile-nav-', ''),
  );

const signIn = (rights: readonly LedgerRight[]) => {
  shell.value = { rights, badges: undefined };
};
/** What the wide nav offers: the main links, then More. */
const expected = (rights: readonly LedgerRight[]) => {
  const entries = navFor(rights);
  return [
    ...entries.filter((entry) => entry.group === 'main').map((entry) => entry.id),
    ...entries.filter((entry) => entry.group === 'more').map((entry) => entry.id),
  ];
};

describe('the Ledger phone menu', () => {
  it.each(['owner', 'admin', 'bookkeeper', 'approver', 'viewer', 'submitter'] as const)(
    'offers a %s the pages of their role',
    async (role: LedgerRole) => {
      const rights = rightsFor(role);
      signIn(rights);
      await openSheet();
      expect(offered()).toEqual(expected(rights));
      expect(offered().length).toBeGreaterThan(0);
    },
  );

  it('offers a person who only submits expenses fewer pages than an owner', async () => {
    signIn(rightsFor('submitter'));
    await openSheet();
    expect(offered().length).toBeLessThan(NAV.length);
    expect(offered()).not.toContain('settings');
  });

  it('follows the rights the person holds, not a role name', async () => {
    const rights: LedgerRight[] = ['bill:approve'];
    signIn(rights);
    await openSheet();
    expect(offered()).toEqual(expected(rights));
  });

  it('draws nothing, not even the button, for a person with no rights', async () => {
    signIn(rightsFor('none'));
    await render();
    expect(trigger()).toBeNull();
  });

  it('closes when the person goes to another page', async () => {
    signIn(rightsFor('owner'));
    await openSheet();
    expect(document.querySelector('[data-testid="mobile-nav"]')).toBeTruthy();
    shell.pathname = '/invoices';
    await render();
    expect(document.querySelector('[data-testid="mobile-nav"]')).toBeNull();
  });
});
