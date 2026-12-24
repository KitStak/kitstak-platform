// @vitest-environment jsdom
/** UX-01: matching accounts asks before changed choices are dropped, and a search stays on its step. */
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

const save = vi.hoisted(() => vi.fn());
vi.mock('@/server/actions/sync', () => ({ saveMappingAction: save }));

import { MappingWizard } from './mapping-wizard';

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

const account = (id: string, number: string, name: string) => ({
  id,
  number,
  name,
  type: 'Expense',
  systemKey: null,
  used: true,
  current: null,
  suggestion: { kind: 'none' },
});
const data = {
  companyName: 'Acme',
  accounts: [account('a1', '6000', 'Rent'), account('a2', '6100', 'Freight')],
  remoteAccounts: [],
  terms: [],
  remoteTerms: [],
  parties: [],
  remoteCustomers: [],
  remoteVendors: [],
  openings: [
    {
      kind: 'invoice',
      id: 'i1',
      number: '1001',
      party: 'Bolt',
      date: '2026-11-01',
      balanceCents: 5000,
      current: null,
      found: 'r1',
    },
  ],
  startDate: '2026-12-01',
  taxMode: 'item_liability',
  mappedAt: null,
};
const open = () => show(<MappingWizard data={data as never} />);
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Find an account"]');
const step = (title: string) =>
  act(async () => {
    const found = [...document.querySelectorAll<HTMLElement>('[data-testid=map-steps] button')].find(
      (entry) => entry.textContent?.includes(title),
    );
    found!.click();
  });

describe('Match accounts', () => {
  it("leaves at once with only Ledger's own suggestions, even after a search", async () => {
    await open();
    await type(search(), 'rent');
    expect(reloadAsks()).toBe(false);
    await press('Cancel');
    expect(asks()).toBe(false);
    expect(push).toHaveBeenCalledWith('/settings/accounting');
  });

  it('asks on Cancel and a reload once a choice changed', async () => {
    await open();
    await step('Already in QuickBooks');
    const link = document.querySelector<HTMLElement>('[data-testid=map-openings] [role=checkbox]')!;
    await act(async () => link.click());
    expect(reloadAsks()).toBe(true);
    await step('Accounts');
    await press('Cancel');
    expect(asks()).toBe(true);
    await press('Keep editing');
    expect(push).not.toHaveBeenCalled();
    await press('Cancel');
    await press('Discard changes');
    expect(push.mock.calls).toEqual([['/settings/accounting']]);
  });

  it('a link clicked while the matches are being saved asks too', async () => {
    save.mockReturnValue(new Promise(() => {}));
    await show(
      <>
        <a href="/elsewhere">Elsewhere</a>
        <MappingWizard data={data as never} />
      </>,
    );
    await step('Already in QuickBooks');
    await act(async () =>
      document.querySelector<HTMLElement>('[data-testid=map-openings] [role=checkbox]')!.click(),
    );
    await step('Start date and tax');
    await press('Save and start sending');
    expect(save).toHaveBeenCalledOnce();
    await act(async () => document.querySelector<HTMLElement>('a[href="/elsewhere"]')!.click());
    expect(asks()).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('starts every step with its whole list: a search does not follow Back or a step', async () => {
    await open();
    const rows = () => document.querySelectorAll('[data-testid=map-accounts] li').length;
    expect(rows()).toBe(2);
    await step('Customers and vendors');
    await type(document.querySelector('input[aria-label="Find a customer or vendor"]'), 'rent');
    await step('Accounts');
    expect(search()?.value).toBe('');
    expect(rows()).toBe(2);
    await step('Customers and vendors');
    await type(document.querySelector('input[aria-label="Find a customer or vendor"]'), 'rent');
    await press('Back');
    await press('Back');
    expect(search()?.value).toBe('');
    expect(rows()).toBe(2);
  });
});
