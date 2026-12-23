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
import { canCrew, type CrewAction, type CrewRole } from '@/lib/permissions';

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

const signIn = (crewRole: CrewRole, can = (action: CrewAction) => canCrew(crewRole, action)) => {
  shell.value = { crewRole, can, badges: undefined };
};
/** What the wide nav offers: Today first, then the main links, then More. */
const expected = (role: CrewRole, can?: (action: CrewAction) => boolean) => {
  const entries = navFor(role, can);
  return [
    ...entries.filter((entry) => entry.group !== 'more').map((entry) => entry.id),
    ...entries.filter((entry) => entry.group === 'more').map((entry) => entry.id),
  ];
};

describe('the Crew phone menu', () => {
  it.each(['owner', 'supervisor', 'lead', 'viewer'] as const)(
    'offers a %s the pages of their role',
    async (role) => {
      signIn(role);
      await openSheet();
      expect(offered()).toEqual(expected(role));
      expect(offered().length).toBeGreaterThan(0);
    },
  );

  it('offers a lead fewer pages than an owner, and never Settings', async () => {
    signIn('lead');
    await openSheet();
    expect(offered()).not.toContain('settings');
    expect(offered().length).toBeLessThan(NAV.length);
  });

  it('follows the person’s grants, like the wide nav', async () => {
    const can = (action: CrewAction) => action === 'crew:read';
    signIn('none', can);
    await openSheet();
    expect(offered()).toEqual(expected('none', can));
  });

  it('draws nothing, not even the button, for a person with no access', async () => {
    signIn('none');
    await render();
    expect(trigger()).toBeNull();
  });

  it('marks the page the person is on and closes when they go to another', async () => {
    signIn('owner');
    shell.pathname = '/people';
    await openSheet();
    const current = document.querySelector('[data-testid="mobile-nav"] a[aria-current="page"]');
    expect(current?.getAttribute('data-testid')).toBe('mobile-nav-people');
    shell.pathname = '/schedule';
    await render();
    expect(document.querySelector('[data-testid="mobile-nav"]')).toBeNull();
  });
});
