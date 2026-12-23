/**
 * DYN-13: the CRM's menus, rendered for each role with the role's real permissions. A CRM menu keeps an
 * action a role lacks in place and turns it off, so each list below is what the role can choose. The lists
 * are written out: a change to what a role is offered shows here.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui';
import { ORG_ROLES, permissionsFor, type OrgRole } from '@/server/rbac/permissions';
import type { BoardSummaryDto, FolderDto, WorkspaceDto } from './api';
import { OrgProvider } from './org-context';
import { ThemeProvider } from './theme';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/auth-client', () => ({ signOut: vi.fn() }));
// The menus read favorites, workspaces and folder icons; what a role may do does not come from there.
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  apiRequest: vi.fn(async () => []),
}));

const { UserMenu } = await import('./user-menu');
const { AddMenu } = await import('./sidebar/add-menu');
const { WorkspaceMenu } = await import('./sidebar/workspace-menu');
const { BoardMenu, FolderMenu } = await import('./sidebar/tree-menus');

const workspace = { id: 'w1', name: 'Sales', color: 'blue', icon: null, kind: 'open' } as WorkspaceDto;
const folder = { id: 'f1', workspaceId: 'w1', parentId: null, name: 'Q1', color: null } as FolderDto;
const board = {
  id: 'b1',
  workspaceId: 'w1',
  folderId: null,
  name: 'Deals',
  kind: 'deals',
  itemTerminology: 'Deal',
} as unknown as BoardSummaryDto;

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

/** Opens the menu with the keyboard as this role and returns what can be chosen, or null when it will not open. */
async function choices(role: OrgRole, menu: ReactNode): Promise<string[] | null> {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <OrgProvider
            value={{
              org: { id: 'o1', name: 'Acme', slug: 'acme', logo: null } as never,
              user: { id: 'u1', name: 'Pat', email: 'pat@acme.test', image: null } as never,
              role,
              permissions: permissionsFor([role]),
            }}
          >
            <ThemeProvider>{menu}</ThemeProvider>
          </OrgProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  if (trigger.disabled) return null;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')];
  expect(items.length).toBeGreaterThan(0);
  return items
    .filter((item) => !item.hasAttribute('data-disabled'))
    .map((item) => LABELS.find((label) => item.textContent!.startsWith(label)) ?? item.textContent!);
}

/** Longest first, so an item with a description or a shortcut reads as its label. */
const LABELS = [
  'New board in folder',
  'New sub-folder',
  'New board',
  'New dashboard',
  'New folder',
  'Choose from templates',
  'Import data',
  'Archive folder',
  'Delete folder',
  'Rename',
  'Keyboard shortcuts',
];

const MENUS: Readonly<Record<string, ReactNode>> = {
  account: <UserMenu />,
  add: <AddMenu workspaceId="w1" />,
  workspace: <WorkspaceMenu workspace={workspace} />,
  folder: <FolderMenu folder={folder} actions={{} as never} onRename={() => undefined} />,
  board: <BoardMenu board={board} href="/b1" folders={[]} actions={{} as never} onRename={() => undefined} />,
};

const CHOICES: Readonly<Record<string, Readonly<Record<OrgRole, readonly string[] | null>>>> = {
  account: {
    owner: [
      'My profile',
      'Theme',
      'Keyboard shortcuts',
      'Settings',
      'Plan and payment',
      'Members & teams',
      'Archive',
      'Trash',
      'Log out',
    ],
    admin: [
      'My profile',
      'Theme',
      'Keyboard shortcuts',
      'Settings',
      'Plan and payment',
      'Members & teams',
      'Archive',
      'Trash',
      'Log out',
    ],
    member: ['My profile', 'Theme', 'Keyboard shortcuts', 'Members & teams', 'Archive', 'Trash', 'Log out'],
    viewer: ['My profile', 'Theme', 'Keyboard shortcuts', 'Members & teams', 'Archive', 'Trash', 'Log out'],
    guest: ['My profile', 'Theme', 'Keyboard shortcuts', 'Archive', 'Trash', 'Log out'],
  },
  add: {
    owner: ['New board', 'New dashboard', 'New folder', 'Choose from templates', 'Import data'],
    admin: ['New board', 'New dashboard', 'New folder', 'Choose from templates', 'Import data'],
    member: ['New board', 'New dashboard', 'New folder', 'Choose from templates', 'Import data'],
    viewer: null,
    guest: null,
  },
  workspace: {
    owner: [
      'Workspace overview',
      'Manage members',
      'Rename',
      'Change color',
      'Change icon',
      'Sort tree',
      'Add to favorites',
      'Collapse all folders',
      'Delete workspace',
    ],
    admin: [
      'Workspace overview',
      'Manage members',
      'Rename',
      'Change color',
      'Change icon',
      'Sort tree',
      'Add to favorites',
      'Collapse all folders',
      'Delete workspace',
    ],
    member: [
      'Workspace overview',
      'Manage members',
      'Rename',
      'Change color',
      'Change icon',
      'Sort tree',
      'Add to favorites',
      'Collapse all folders',
    ],
    viewer: ['Workspace overview', 'Manage members', 'Sort tree', 'Add to favorites', 'Collapse all folders'],
    guest: ['Workspace overview', 'Manage members', 'Sort tree', 'Add to favorites', 'Collapse all folders'],
  },
  folder: {
    owner: [
      'New board in folder',
      'New sub-folder',
      'Rename',
      'Change color',
      'Change icon',
      'Add to favorites',
      'Move to',
      'Collapse all folders',
      'Archive folder',
      'Delete folder',
    ],
    admin: [
      'New board in folder',
      'New sub-folder',
      'Rename',
      'Change color',
      'Change icon',
      'Add to favorites',
      'Move to',
      'Collapse all folders',
      'Archive folder',
      'Delete folder',
    ],
    member: [
      'New board in folder',
      'New sub-folder',
      'Rename',
      'Change color',
      'Change icon',
      'Add to favorites',
      'Move to',
      'Collapse all folders',
      'Archive folder',
      'Delete folder',
    ],
    viewer: ['Add to favorites', 'Collapse all folders'],
    guest: ['Add to favorites', 'Collapse all folders'],
  },
  board: {
    owner: [
      'Open in new tab',
      'Rename',
      'Add to favorites',
      'Duplicate',
      'Move to',
      'Copy link',
      'Archive',
      'Delete',
    ],
    admin: [
      'Open in new tab',
      'Rename',
      'Add to favorites',
      'Duplicate',
      'Move to',
      'Copy link',
      'Archive',
      'Delete',
    ],
    member: [
      'Open in new tab',
      'Rename',
      'Add to favorites',
      'Duplicate',
      'Move to',
      'Copy link',
      'Archive',
      'Delete',
    ],
    viewer: ['Open in new tab', 'Add to favorites', 'Copy link'],
    guest: ['Open in new tab', 'Add to favorites', 'Copy link'],
  },
};

describe.each(Object.keys(MENUS))('the CRM %s menu', (menu) => {
  it.each(ORG_ROLES)('offers a %s what the role can do', async (role) => {
    expect(await choices(role, MENUS[menu])).toEqual(CHOICES[menu]![role]);
  });
});
