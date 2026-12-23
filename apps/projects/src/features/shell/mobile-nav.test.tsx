// @vitest-environment jsdom
/**
 * UX-06: on a phone the sidebar moves into a drawer. The drawer has to offer the same links the
 * docked sidebar offers this person, no more and no fewer, and close when a page is picked.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui';

const shell = vi.hoisted(() => ({ value: {} as Record<string, unknown>, pathname: '/' }));
const data = vi.hoisted(() => {
  const project = (key: string, over: object) => ({
    id: key,
    key,
    name: key,
    icon: 'folder',
    color: 'gray',
    status: 'active',
    spaceId: null,
    starred: false,
    health: 'on_track',
    ...over,
  });
  return {
    projects: [
      project('OPS', { spaceId: 'space-1', starred: true }),
      project('LOOSE', {}),
      project('DONE', { status: 'completed', spaceId: 'space-1' }),
    ],
    spaces: [{ id: 'space-1', name: 'Warehouse', icon: 'folder', color: 'gray' }],
  };
});

vi.mock('./shell-context', () => ({ useShell: () => shell.value }));
vi.mock('next/navigation', () => ({
  usePathname: () => shell.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/hooks/use-data', () => ({
  useProjects: () => ({ data: data.projects, isLoading: false }),
  useSpaces: () => ({ data: data.spaces }),
  useUnreadCount: () => ({ data: { count: 3 } }),
}));
vi.mock('@/features/projects/health', () => ({ ProjectHealthDot: () => null }));
vi.mock('./sidebar-programs', () => ({
  ProgramRow: () => null,
  SidebarProgramsSection: () => null,
  useProgramNavCounts: () => ({ running: 2 }),
  useStarredPrograms: () => [],
}));

const { MobileNav } = await import('./mobile-nav');
const { Sidebar } = await import('./sidebar');
const { useShellStore } = await import('./store');

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no ResizeObserver; the drawer's close button measures itself with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  shell.pathname = '/';
  useShellStore.setState({ mobileNavOpen: false, sidebarCollapsed: false, collapsedSpaceIds: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const signIn = (canCreate: boolean, access: 'full' | 'read_only' = 'full') => {
  shell.value = { can: (right: string) => canCreate && right === 'project:create', plan: { access } };
};
const render = () =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <div data-testid="docked">
            <Sidebar />
          </div>
          <MobileNav />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
const drawer = () => document.querySelector<HTMLElement>('[data-testid="mobile-nav"]');
const open = () => act(async () => useShellStore.getState().setMobileNavOpen(true));
const links = (within: string) =>
  [...document.querySelectorAll(`[data-testid="${within}"] a`)].map(
    (link) => `${link.getAttribute('aria-label') ?? link.textContent} ${link.getAttribute('href')}`,
  );

describe('the Projects phone drawer', () => {
  it('is shut until the menu button opens it', async () => {
    signIn(true);
    await render();
    expect(drawer()).toBeNull();
    await open();
    expect(drawer()).not.toBeNull();
  });

  it.each([
    ['a person who can create projects', true, 'full'],
    ['a person who only reads', false, 'full'],
    ['everyone on a view only plan', true, 'read_only'],
  ] as const)('offers %s the same links as the docked sidebar', async (_who, canCreate, access) => {
    signIn(canCreate, access);
    await render();
    await open();
    expect(links('mobile-nav')).toEqual(links('docked'));
    expect(links('mobile-nav').some((link) => link.startsWith('Home'))).toBe(true);
    expect(links('mobile-nav').some((link) => link.startsWith('Settings'))).toBe(true);
    const createLink = links('mobile-nav').some((link) => link.startsWith('New project'));
    expect(createLink).toBe(canCreate && access === 'full');
  });

  it('shows full labels even when the docked sidebar is folded to icons', async () => {
    signIn(true);
    useShellStore.setState({ sidebarCollapsed: true });
    await render();
    await open();
    expect(drawer()!.querySelector('[data-testid="nav-home"]')!.textContent).toBe('Home');
    expect(drawer()!.querySelector('[data-testid="sidebar-toggle"]')).toBeNull();
    expect(links('mobile-nav').length).toBeGreaterThan(links('docked').length);
  });

  it('lists open projects under their space and leaves finished ones out', async () => {
    signIn(true);
    await render();
    await open();
    const spaces = drawer()!.querySelector('[data-testid="sidebar-spaces"]')!.textContent;
    expect(spaces).toContain('OPS');
    expect(spaces).toContain('LOOSE');
    expect(spaces).not.toContain('DONE');
  });

  it('marks the page the person is on and closes when they go to another', async () => {
    signIn(true);
    shell.pathname = '/projects';
    await render();
    await open();
    const current = drawer()!.querySelector('a[aria-current="page"]');
    expect(current?.getAttribute('data-testid')).toBe('nav-projects');
    shell.pathname = '/inbox';
    await render();
    expect(drawer()).toBeNull();
  });
});
