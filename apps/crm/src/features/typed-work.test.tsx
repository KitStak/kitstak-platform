/** UX-01: the CRM's step by step dialogs ask before typed work is dropped, on every way out. */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
}));

const lead = {
  id: 'lead-1',
  name: 'Ana Ruiz',
  boardId: 'b1',
  email: 'ana@example.com',
  phone: null,
  company: 'Acme',
  title: null,
  domain: null,
  owner: null,
  source: null,
};
vi.mock('./crm/api', () => ({
  useConversionPreview: () => ({
    data: {
      lead,
      converted: null,
      boards: { accounts: null, contacts: null, deals: null },
      accountMatches: [],
      contactMatches: [],
      stages: [],
      defaultStageId: null,
      currency: 'USD',
      users: [],
      canEdit: true,
    },
    isError: false,
    isFetching: false,
    isFetchedAfterMount: true,
  }),
  useConvertLead: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock('./shell/org-context', () => ({ useOrg: () => ({ org: { slug: 'acme' } }) }));
vi.mock('@/lib/hooks', () => ({ useWorkspaces: () => ({ data: [], isPending: false }) }));
vi.mock('./dashboards/hooks', () => ({
  useDashboardSources: () => ({ data: { boards: [] }, isPending: false }),
  useCreateDashboardFlow: () => ({
    isPending: false,
    mutate: (_: unknown, { onSuccess }: { onSuccess: (dashboard: object) => void }) =>
      onSuccess({ id: 'd1', name: 'Q4' }),
  }),
  useWidgetPreview: () => ({ data: undefined, isPending: true, isError: false, isFetching: false }),
}));

import { ConvertLeadDialog } from './crm/convert/convert-lead-dialog';
import { AddWidgetDialog } from './dashboards/components/add-widget-dialog';
import { CreateDashboardDialog } from './dashboards/components/create-dashboard-dialog';

let host: HTMLElement;
let root: Root;

const show = (node: ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>));
const buttons = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].filter(
    (entry) => (entry.getAttribute('aria-label') ?? entry.textContent)?.trim() === name,
  );
/** The last one: the question opens over the form. */
const press = (name: string) =>
  act(async () => {
    const found = buttons(name).at(-1);
    if (!found) throw new Error(`No ${name} button`);
    found.click();
  });
const type = (field: Element | null, value: string) =>
  act(async () => {
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement))
      throw new Error('No such field');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const escape = () =>
  act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
const asks = () => document.body.textContent?.includes('Leave without saving?') ?? false;
const reloadAsks = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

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
  Element.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  push.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const onOpenChange = vi.fn();
beforeEach(() => onOpenChange.mockClear());

const nameField = () => document.querySelector('[role=dialog] input:not([type=radio]):not([type=checkbox])');
const screens = [
  {
    name: 'Convert lead',
    node: <ConvertLeadDialog itemId="lead-1" open onOpenChange={onOpenChange} />,
    ready: async () => {},
    change: () => type(nameField(), 'Acme Holdings'),
  },
  {
    name: 'New dashboard',
    node: <CreateDashboardDialog open onOpenChange={onOpenChange} orgSlug="acme" />,
    ready: async () => {},
    change: () => type(nameField(), 'Q4 sales'),
  },
  {
    name: 'Add widget',
    node: (
      <AddWidgetDialog
        open
        onOpenChange={onOpenChange}
        dashboardId="d1"
        initialKind="text"
        sources={undefined}
        dashboardBoardIds={[]}
        filters={{} as never}
        orgSlug="acme"
        adding={false}
        onAdd={() => {}}
      />
    ),
    ready: async () => {},
    change: () => press('Large'),
  },
];

describe.each(screens)('$name', ({ node, change }) => {
  it('closes at once when nothing was entered', async () => {
    await show(node);
    expect(reloadAsks()).toBe(false);
    await press('Cancel');
    expect(asks()).toBe(false);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks on Cancel, Escape and a reload; Keep editing stays, Discard changes closes', async () => {
    await show(node);
    await change();
    expect(reloadAsks()).toBe(true);
    for (const leave of [() => press('Cancel'), escape]) {
      await leave();
      expect(asks()).toBe(true);
      expect(onOpenChange).not.toHaveBeenCalled();
      await press('Keep editing');
      expect(asks()).toBe(false);
    }
    await press('Cancel');
    await press('Discard changes');
    expect(onOpenChange.mock.calls).toEqual([[false]]);
  });
});

it('New dashboard does not ask after it was made', async () => {
  await show(<CreateDashboardDialog open onOpenChange={onOpenChange} orgSlug="acme" />);
  await type(nameField(), 'Q4 sales');
  await press('Next');
  await press('Create dashboard');
  expect(asks()).toBe(false);
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(push).toHaveBeenCalledWith('/acme/dashboards/d1?add=1');
});

it('Add widget asks before Back to the gallery drops the settings', async () => {
  await show(screens[2]!.node);
  await press('Large');
  await press('Back to gallery');
  expect(asks()).toBe(true);
  await press('Discard changes');
  expect(document.querySelector('[data-testid=widget-gallery]')).not.toBeNull();
  expect(onOpenChange).not.toHaveBeenCalled();
});
