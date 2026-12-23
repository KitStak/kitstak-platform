// @vitest-environment jsdom
/**
 * The create menu of the top bar (DYN-13, DYN-16) and the phone drawer (UX-06), rendered for each
 * workspace role. The top bar, the menu, the drawer and the rules behind them are the real ones; only
 * the answers of the API are made up here.
 */
import { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui';
import { ORG_ROLES, type OrgRole } from '@/lib/permissions';
import type { ProjectSummary } from '@/lib/types';
import { navigation, sidebarPages } from './navigation';
import { ShellProvider, type ShellContextValue } from './shell-context';
import { useShellStore } from './store';

const api = vi.hoisted(() => ({ projects: [] as unknown[], programs: [] as unknown[] }));
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/api-client', async (original) => ({
  ...(await original<object>()),
  apiGet: async (path: string) => {
    if (/^\/?(api\/v1\/)?projects(\?|$)/.test(path)) return api.projects;
    if (/^\/?(api\/v1\/)?programs(\?|$)/.test(path)) return api.programs;
    if (path.includes('unread')) return { count: 0 };
    return [];
  },
}));
vi.mock('@/lib/auth-client', () => ({ signOut: vi.fn(), organization: { setActive: vi.fn() } }));
vi.mock('@/server/actions/projects', () => ({ starProjectAction: vi.fn() }));
vi.mock('@/features/task/running-timer-pill', () => ({ RunningTimerPill: () => null }));

const { TopBar } = await import('./top-bar');
const { MobileNav } = await import('./mobile-nav');

let host: HTMLElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has neither; the menu and the drawer measure themselves with them.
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
  api.projects = [];
  api.programs = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => useShellStore.getState().setMobileNavOpen(false));
  host.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const project = (role: string): ProjectSummary =>
  ({ id: 'p1', key: 'OPS', name: 'Operations', role, status: 'active', spaceId: null }) as ProjectSummary;

const render = async (
  role: OrgRole,
  node: ReactNode,
  over: { readOnly?: boolean; automations?: boolean } = {},
) => {
  const org = { id: 'o1', name: 'Acme', slug: 'acme', logo: null, role };
  const value = {
    automationsEnabled: over.automations ?? true,
    fieldManagementEnabled: true,
    user: { id: 'u1', name: 'Pat', email: 'pat@acme.test', image: null },
    org,
    orgRole: role,
    orgs: [org],
    appUrls: { portal: 'http://p.test', crm: 'http://c.test', wms: 'http://w.test', projects: '/' },
    modules: { crm: false, wms: false, projects: true },
    integrations: { crm: false, wms: false },
    plan: { access: over.readOnly ? 'read_only' : 'full', notice: null },
  } satisfies ShellContextValue;
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ShellProvider value={value}>{node}</ShellProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  // The lists reach the screen one timer after the last fetch ends, so wait for that one too.
  await act(async () => {
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await new Promise((done) => setTimeout(done, 0));
  });
};

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Opens the create menu the way the keyboard does and reads its rows, in order. */
const createRows = async () => {
  const trigger = byTestId('topbar-create-menu');
  if (!trigger) return null;
  await act(
    async () => void trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  return [...document.querySelectorAll('[role="menuitem"]')].map((row) =>
    row.getAttribute('data-testid')!.replace('topbar-', ''),
  );
};

const ALL = ['new-task', 'new-build', 'new-project', 'new-program', 'new-form', 'new-automation', 'invite'];
const WORK = ['new-task', 'new-build'];
const OFFERED: Record<OrgRole, readonly string[]> = {
  owner: ALL,
  admin: ALL,
  member: ALL.filter((row) => row !== 'invite'),
  viewer: WORK,
  guest: WORK,
};

describe('the create menu of the top bar', () => {
  it.each(ORG_ROLES)('offers a %s who edits a project what the role can create', async (role) => {
    api.projects = [project('editor')];
    await render(role, <TopBar />);
    expect(byTestId('topbar-quick-add')).not.toBeNull();
    expect(await createRows()).toEqual(OFFERED[role]);
  });

  it.each(ORG_ROLES)('offers a %s with no project to add to no task and no build', async (role) => {
    api.projects = [project('viewer')];
    await render(role, <TopBar />);
    expect(byTestId('topbar-quick-add')).toBeNull();
    const rows = OFFERED[role].filter((row) => !WORK.includes(row));
    // A viewer or a guest is left with nothing to create, so there is no menu to open.
    expect(await createRows()).toEqual(rows.length ? rows : null);
  });

  it('leaves out the create pages on a view only plan, and automations when they are off', async () => {
    api.projects = [project('owner')];
    await render('owner', <TopBar />, { readOnly: true });
    expect(await createRows()).toEqual([...WORK, 'invite']);
  });

  it('leaves out New automation when automations are off', async () => {
    api.projects = [project('owner')];
    await render('owner', <TopBar />, { automations: false });
    expect(await createRows()).toEqual(ALL.filter((row) => row !== 'new-automation'));
  });
});

describe('the phone drawer', () => {
  const openDrawer = async (role: OrgRole, over?: { readOnly?: boolean }) => {
    await render(role, <MobileNav />, over);
    await act(async () => useShellStore.getState().setMobileNavOpen(true));
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await act(async () => undefined);
  };
  const pages = () =>
    [...document.querySelectorAll('[data-testid="mobile-nav"] a[data-testid^="nav-"]')].map((link) =>
      link.getAttribute('href'),
    );
  const createLinks = () =>
    [...document.querySelectorAll('[data-testid="mobile-nav"] a[aria-label^="New "]')].map((link) =>
      link.getAttribute('aria-label'),
    );

  it.each(ORG_ROLES)('gives a %s every page of the wide sidebar, in its order', async (role) => {
    await openDrawer(role);
    const wide = sidebarPages(0, navigation());
    expect(pages()).toEqual([...wide.primary, ...wide.secondary, wide.settings].map((page) => page.href));
  });

  it.each(ORG_ROLES)('offers a %s a new project only with the right to start one', async (role) => {
    await openDrawer(role);
    expect(createLinks().includes('New project')).toBe(['owner', 'admin', 'member'].includes(role));
  });

  it('offers no new project on a view only plan', async () => {
    await openDrawer('owner', { readOnly: true });
    expect(createLinks()).toEqual([]);
  });

  it('is closed until it is asked for', async () => {
    await render('owner', <MobileNav />);
    expect(byTestId('mobile-nav')).toBeNull();
  });
});
