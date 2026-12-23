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
import { canPulse, type PulseAction, type PulseRole } from '@/lib/permissions';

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

const signIn = (
  pulseRole: PulseRole,
  seesMoney = true,
  can = (action: PulseAction) => canPulse(pulseRole, action),
) => {
  shell.value = { pulseRole, seesMoney, can, badges: undefined, programs: false };
};
const expected = (role: PulseRole, seesMoney = true) => {
  const entries = navFor(role, seesMoney, { programs: false });
  return [
    ...entries.filter((entry) => entry.group === 'main').map((entry) => entry.id),
    ...entries.filter((entry) => entry.group === 'more').map((entry) => entry.id),
  ];
};

describe('the Pulse phone menu', () => {
  it.each(['owner', 'manager', 'supervisor', 'viewer'] as const)(
    'offers a %s the pages of their role',
    async (role) => {
      signIn(role);
      await openSheet();
      expect(offered()).toEqual(expected(role));
      expect(offered().length).toBeGreaterThan(0);
    },
  );

  it('leaves the money pages out for a person who does not see money', async () => {
    signIn('manager', false);
    await openSheet();
    const money = NAV.filter((entry) => entry.money).map((entry) => entry.id);
    expect(money.length).toBeGreaterThan(0);
    expect(offered()).toEqual(expected('manager', false));
    for (const id of money) expect(offered()).not.toContain(id);
  });

  it('offers a person with a read grant and no role what a viewer sees', async () => {
    signIn('none', true, (action) => action === 'pulse:read');
    await openSheet();
    expect(offered()).toEqual(expected('viewer'));
  });

  it('draws nothing, not even the button, for a person with no access', async () => {
    signIn('none', true, () => false);
    await render();
    expect(trigger()).toBeNull();
  });

  it('closes when the person goes to another page', async () => {
    signIn('owner');
    await openSheet();
    expect(document.querySelector('[data-testid="mobile-nav"]')).toBeTruthy();
    shell.pathname = '/jobs';
    await render();
    expect(document.querySelector('[data-testid="mobile-nav"]')).toBeNull();
  });
});
