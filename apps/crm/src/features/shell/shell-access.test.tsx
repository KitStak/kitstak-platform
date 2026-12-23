import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORG_ROLES, permissionsFor, type OrgRole } from '@/server/rbac/permissions';
import { ShortcutsDialog } from './dialogs/shortcuts-dialog';
import { buildNavCommands } from './nav-registry';
import { OrgProvider, type OrgContextValue } from './org-context';
import { paletteActionsFor } from './palette-actions';
import { useShellHotkeys } from './use-shell-hotkeys';

/**
 * UX-04 for the CRM: the palette, the G keys and the shortcut sheet offer a person only what their
 * role opens. The key handler and the sheet are the real ones, rendered per role.
 */
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/acme' }));
let boards: { primary: Record<string, { id: string }> } | undefined;
vi.mock('@/features/crm/api', () => ({ useCrmBoards: () => ({ data: boards }) }));

const context = (role: OrgRole): OrgContextValue => ({
  org: { id: 'org-1', slug: 'acme', name: 'Acme' } as OrgContextValue['org'],
  user: { id: 'user-1', name: 'Pat', email: 'pat@acme.test' } as OrgContextValue['user'],
  role,
  permissions: permissionsFor([role]),
});

function Shell() {
  useShellHotkeys();
  return <ShortcutsDialog open onOpenChange={() => undefined} />;
}

function Keys() {
  useShellHotkeys();
  return null;
}

let host: HTMLDivElement;
let root: Root;
const render = (role: OrgRole, node: React.ReactNode) =>
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <OrgProvider value={context(role)}>{node}</OrgProvider>
      </QueryClientProvider>,
    ),
  );

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  boards = { primary: { deals: { id: 'd1' } } };
  push.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const sheet = () =>
  [...document.querySelectorAll('dt')]
    .map((row) => row.textContent)
    .filter((label) => label?.startsWith('Go to'));

const press = (key: string) => {
  push.mockClear();
  for (const each of ['g', key])
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: each, bubbles: true })));
  return push.mock.calls[0]?.[0] as string | undefined;
};

const STAFF = ['Go to Home', 'Go to My work', 'Go to Inbox', 'Go to Pipeline', 'Go to Dashboards'];

describe('the shortcut sheet and the G keys per role', () => {
  it.each(ORG_ROLES)('lists for a %s only the pages their keys open', (role) => {
    render(role, <Shell />);
    expect(sheet()).toEqual(role === 'guest' ? STAFF.filter((row) => row !== 'Go to Dashboards') : STAFF);
  });

  it.each(ORG_ROLES)('opens dashboards from G D for a %s only with the right', (role) => {
    render(role, <Keys />);
    expect(press('d')).toBe(role === 'guest' ? undefined : '/acme/dashboards');
    expect(press('m')).toBe('/acme/my-work');
    expect(press('p')).toBe('/acme/crm/pipeline');
  });

  it('has no pipeline key or row without a deals board', () => {
    boards = { primary: {} };
    render('owner', <Shell />);
    expect(sheet()).not.toContain('Go to Pipeline');
    render('owner', <Keys />);
    expect(press('p')).toBeUndefined();
  });
});

describe('the palette rows per role', () => {
  const pages = (role: OrgRole) =>
    buildNavCommands({
      orgSlug: 'acme',
      workspaces: [{ id: 'w1', name: 'Sales' }],
      permissions: permissionsFor([role]),
    }).map((row) => row.id);

  it('lists the pages each role may open', () => {
    const own = ['go-home', 'go-mywork', 'go-inbox'];
    expect(pages('guest')).toEqual([...own, 'go-trash', 'go-settings']);
    expect(pages('viewer')).toEqual([
      ...own,
      'go-dashboards',
      'go-automations',
      'go-trash',
      'go-settings',
      'go-ws-w1',
    ]);
    const member = [...pages('viewer')];
    member.splice(member.indexOf('go-trash'), 0, 'go-import');
    expect(pages('member')).toEqual(member);
    for (const role of ['admin', 'owner'] as const) expect(pages(role)).toContain('go-admin');
  });

  it('offers the actions each role may take', () => {
    const everyone = ['theme', 'sidebar', 'shortcuts'];
    expect(paletteActionsFor(permissionsFor(['guest']), true)).toEqual(everyone);
    expect(paletteActionsFor(permissionsFor(['viewer']), true)).toEqual(everyone);
    expect(paletteActionsFor(permissionsFor(['owner']), true)).toEqual([
      'new-board',
      'import',
      'invite',
      ...everyone,
    ]);
    expect(paletteActionsFor(permissionsFor(['owner']), false)).not.toContain('new-board');
    for (const role of ORG_ROLES) {
      const held = permissionsFor([role]);
      expect(paletteActionsFor(held, true).includes('import')).toBe(held.includes('data:import'));
      expect(paletteActionsFor(held, true).includes('invite')).toBe(held.includes('member:invite'));
    }
  });
});
