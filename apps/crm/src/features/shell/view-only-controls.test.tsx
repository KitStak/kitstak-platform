/**
 * View only in the CRM (UX-05, docs/billing/SPEC.md 9.4): the shell holds back every control whose
 * label starts a change, and the parts a person may still use in view only stay in reach: the rules
 * of their own filter and their own password.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewOnlyGuard, WRITE_COMMAND } from '@kitstak/ui/view-only';
import { TooltipProvider } from '@/components/ui';
import type { ColumnDto } from '@/server/services/contracts/dto';

const changePassword = vi.hoisted(() => vi.fn(async () => ({ data: {}, error: null })));
vi.mock('@/lib/auth-client', () => ({
  authClient: {
    changePassword,
    useSession: () => ({ data: null }),
    listSessions: async () => ({ data: [], error: null }),
  },
}));

const { FilterPanel } = await import('@/features/board-toolbar/toolbar/filter-panel');
const { SecurityTab } = await import('@/features/admin/profile/security-tab');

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
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (children: ReactNode) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          {children}
          <ViewOnlyGuard active notice={null} pathname="/acme" writeLabel={WRITE_COMMAND} homeHref="/acme" />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (control) => (control.getAttribute('aria-label') ?? control.textContent) === label,
  )!;
const press = (label: string) => act(async () => button(label).click());
const held = () => document.querySelector<HTMLDialogElement>('[data-testid="view-only-dialog"]')!.open;

const COLUMN = {
  id: 'c1',
  boardId: 'b1',
  key: 'amount',
  title: 'Amount',
  description: null,
  type: 'number',
  scope: 'item',
  settings: {},
  width: 120,
  position: 'a',
  hidden: false,
  required: false,
} as unknown as ColumnDto;

describe('the CRM in view only', () => {
  it('turns the label rule on in the shell', () => {
    const shell = readFileSync(path.join(import.meta.dirname, 'app-shell.tsx'), 'utf8');
    expect(shell).toMatch(/<ViewOnlyGuard[^>]*writeLabel=\{WRITE_COMMAND\}/);
  });

  it('holds back a control that changes data', async () => {
    const save = vi.fn();
    await render(
      <button type="button" onClick={save}>
        New board
      </button>,
    );
    await press('New board');
    expect(save).not.toHaveBeenCalled();
    expect(held()).toBe(true);
  });

  it('still lets a person add and remove the rules of their filter', async () => {
    const onFiltersChange = vi.fn();
    await render(
      <FilterPanel
        columns={[COLUMN]}
        users={[]}
        items={[]}
        filters={{ conjunction: 'and', rules: [{ columnKey: 'amount', operator: 'eq', value: 5 }] }}
        search=""
        personFilter={null}
        visibleCount={0}
        noun="deal"
        onFiltersChange={onFiltersChange}
        onToggleValue={vi.fn()}
        onClearAll={vi.fn()}
      />,
    );
    const rows = () => [...document.querySelectorAll('button[aria-label="Remove rule"]')].length;
    expect(rows()).toBe(1);
    await press('Add rule');
    expect(rows()).toBe(2);
    await press('Remove rule');
    expect(rows()).toBe(1);
    expect(held()).toBe(false);
  });

  it('still lets a person change their password', async () => {
    await render(<SecurityTab />);
    await press('Update password');
    expect(held()).toBe(false);
    // The press reached the form, which asks for the current password.
    expect(document.querySelector('[data-testid="change-password"] [aria-invalid="true"]')).not.toBeNull();
  });
});
