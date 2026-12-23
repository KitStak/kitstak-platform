// @vitest-environment jsdom
import * as React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EMPTY_VALUE } from '../text';
import {
  EntityPanel,
  EntityPanelLink,
  PANEL_EMPTY,
  PANEL_FAILED,
  PANEL_LOADING,
  READ_ONLY_LABEL,
  SECTION_EMPTY,
  SECTION_FAILED,
  activeSection,
  factValue,
  nextTab,
  shownActions,
  subjectLine,
  type EntityPanelSection,
} from './index';

const SUBJECT = { kind: 'Customer', name: 'Acme Products', code: 'CUST-000142', status: 'Active' };
const WAREHOUSE: EntityPanelSection = {
  id: 'wms.customer.warehouse',
  app: 'wms',
  title: 'Warehouse',
  access: 'full',
  actions: [{ id: 'edit', label: 'Edit in WMS' }],
  content: {
    facts: [
      { label: 'Open orders', value: '3', href: 'https://wms.test/orders?client=1' },
      { label: 'Last receipt', value: '' },
    ],
    rows: [{ id: 'o-1', title: 'SO-1042', detail: 'Shipped', href: 'https://wms.test/orders/o-1' }],
    href: 'https://wms.test/clients/1',
  },
};
const FINANCIALS: EntityPanelSection = {
  id: 'ledger.customer.financials',
  app: 'ledger',
  title: 'Financials',
  access: 'read_only',
  actions: [],
  content: { facts: [{ label: 'Open balance', value: '$1,200.00' }] },
};
const actionHref = (section: string, action: string) => `https://app.test/${section}/${action}`;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});

let root: Root | null = null;
let host: HTMLElement | null = null;
function render(node: React.ReactNode) {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(node));
  return host!;
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
const text = (el: Element | null) => el?.textContent ?? '';
const tabs = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

describe('model', () => {
  it('writes the subject line with the shared separator and skips what is missing', () => {
    expect(subjectLine(SUBJECT)).toBe('CUST-000142 · Customer · Active');
    expect(subjectLine({ kind: 'Vendor', name: 'Northwind', status: ' ' })).toBe('Vendor');
  });

  it('shows the shared empty mark for a fact with no value', () => {
    expect(factValue('')).toBe(EMPTY_VALUE);
    expect(factValue('  ')).toBe(EMPTY_VALUE);
    expect(factValue(null)).toBe(EMPTY_VALUE);
    expect(factValue('3')).toBe('3');
  });

  it('keeps the picked section while it exists and falls back to the first', () => {
    const sections = [WAREHOUSE, FINANCIALS];
    expect(activeSection(sections, null)).toBe(WAREHOUSE);
    expect(activeSection(sections, FINANCIALS.id)).toBe(FINANCIALS);
    expect(activeSection(sections, 'gone')).toBe(WAREHOUSE);
    expect(activeSection([], 'gone')).toBeNull();
  });

  it('offers an action only on a full, read section and only with an address', () => {
    expect(shownActions(WAREHOUSE, actionHref)).toEqual([
      { id: 'edit', label: 'Edit in WMS', href: 'https://app.test/wms.customer.warehouse/edit' },
    ]);
    expect(shownActions(WAREHOUSE, undefined)).toEqual([]);
    expect(shownActions(WAREHOUSE, () => undefined)).toEqual([]);
    expect(shownActions({ ...WAREHOUSE, access: 'read_only' }, actionHref)).toEqual([]);
    expect(shownActions({ ...WAREHOUSE, content: null }, actionHref)).toEqual([]);
  });

  it('moves along the tabs with the arrow keys and wraps', () => {
    expect(nextTab(3, 0, 'ArrowRight')).toBe(1);
    expect(nextTab(3, 2, 'ArrowRight')).toBe(0);
    expect(nextTab(3, 0, 'ArrowLeft')).toBe(2);
    expect(nextTab(3, 1, 'Home')).toBe(0);
    expect(nextTab(3, 1, 'End')).toBe(2);
    expect(nextTab(3, 1, 'Enter')).toBe(1);
    expect(nextTab(0, 0, 'ArrowRight')).toBe(-1);
  });
});

describe('EntityPanel', () => {
  const panel = (over: Partial<React.ComponentProps<typeof EntityPanel>> = {}) => (
    <EntityPanel
      open
      onClose={() => {}}
      subject={SUBJECT}
      state="ready"
      sections={[WAREHOUSE, FINANCIALS]}
      actionHref={actionHref}
      {...over}
    />
  );

  it('renders nothing inside the dialog while closed', () => {
    const el = render(panel({ open: false }));
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(dialog.children.length).toBe(0);
  });

  it('opens as a labelled modal with the record in its header', () => {
    const el = render(panel());
    const dialog = el.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    const title = document.getElementById(dialog.getAttribute('aria-labelledby')!);
    expect(text(title)).toBe('Acme Products');
    expect(text(el.querySelector('.ks-entity-line'))).toBe('CUST-000142 · Customer · Active');
  });

  it('shows one tab per section the server sent, in order, and the first section', () => {
    const el = render(panel());
    expect(tabs(el).map(text)).toEqual(['Warehouse', 'Financials']);
    expect(tabs(el).map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    const body = el.querySelector('[role="tabpanel"]')!;
    expect(body.getAttribute('data-section')).toBe(WAREHOUSE.id);
    expect(body.getAttribute('aria-labelledby')).toBe(tabs(el)[0]!.id);
    expect(text(body)).toContain('Open orders');
    expect(text(body)).toContain('SO-1042');
    expect(text(body)).not.toContain('Open balance');
  });

  it('draws facts, the empty mark, rows and links from plain values', () => {
    const el = render(panel());
    const facts = [...el.querySelectorAll('.ks-entity-fact')].map((f) => [
      text(f.querySelector('dt')),
      text(f.querySelector('dd')),
    ]);
    expect(facts).toEqual([
      ['Open orders', '3'],
      ['Last receipt', EMPTY_VALUE],
    ]);
    expect(el.querySelector('.ks-entity-fact a')?.getAttribute('href')).toBe(
      'https://wms.test/orders?client=1',
    );
    expect(el.querySelector('a.ks-entity-row')?.getAttribute('href')).toBe('https://wms.test/orders/o-1');
    expect(text(el.querySelector('.ks-entity-open'))).toBe('Open in WMS');
  });

  it('offers the actions of a full section', () => {
    const el = render(panel());
    const actions = [...el.querySelectorAll('.ks-entity-action')];
    expect(actions.map(text)).toEqual(['Edit in WMS']);
    expect(actions[0]!.getAttribute('href')).toBe('https://app.test/wms.customer.warehouse/edit');
    expect(el.querySelector('[data-testid="entity-panel-read-only"]')).toBeNull();
  });

  it('marks a view only section and offers no action, even if one was sent', () => {
    const sent = { ...FINANCIALS, actions: [{ id: 'invoice', label: 'New invoice' }] };
    const el = render(panel({ sections: [sent] }));
    expect(text(el.querySelector('[data-testid="entity-panel-read-only"]'))).toBe(READ_ONLY_LABEL);
    expect(text(el)).toContain('Open balance');
    expect(el.querySelector('.ks-entity-action')).toBeNull();
  });

  it('never shows a section the server did not send', () => {
    const el = render(panel({ sections: [FINANCIALS] }));
    expect(tabs(el).map(text)).toEqual(['Financials']);
    expect(text(el)).not.toContain('Warehouse');
  });

  it('switches section on click and with the arrow keys', () => {
    const el = render(panel());
    act(() => tabs(el)[1]!.click());
    expect(el.querySelector('[role="tabpanel"]')!.getAttribute('data-section')).toBe(FINANCIALS.id);
    expect(tabs(el).map((t) => t.tabIndex)).toEqual([-1, 0]);
    act(() => {
      tabs(el)[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(el.querySelector('[role="tabpanel"]')!.getAttribute('data-section')).toBe(WAREHOUSE.id);
    expect(document.activeElement).toBe(tabs(el)[0]);
  });

  it('says so when a section could not be read and keeps the others', () => {
    const el = render(panel({ sections: [{ ...WAREHOUSE, content: null }, FINANCIALS] }));
    expect(text(el.querySelector('[role="tabpanel"]'))).toContain(SECTION_FAILED);
    expect(el.querySelector('.ks-entity-action')).toBeNull();
    expect(tabs(el).map(text)).toEqual(['Warehouse', 'Financials']);
  });

  it('says so when a section has nothing yet', () => {
    const el = render(panel({ sections: [{ ...WAREHOUSE, content: { facts: [] } }] }));
    expect(text(el.querySelector('[role="tabpanel"]'))).toContain(SECTION_EMPTY);
  });

  it('shows the loading, failed and empty states without tabs', () => {
    for (const [props, words] of [
      [{ state: 'loading', sections: [] }, PANEL_LOADING],
      [{ state: 'failed', sections: [] }, PANEL_FAILED],
      [{ state: 'ready', sections: [] }, PANEL_EMPTY],
    ] as const) {
      const el = render(panel(props));
      expect(text(el)).toContain(words);
      expect(tabs(el)).toEqual([]);
    }
  });

  it('closes from the button, the backdrop and Escape', () => {
    const onClose = vi.fn();
    const el = render(panel({ onClose }));
    const dialog = el.querySelector('dialog')!;
    act(() => el.querySelector<HTMLButtonElement>('.ks-entity-close')!.click());
    act(() => dialog.click());
    act(() => {
      dialog.dispatchEvent(new Event('close'));
    });
    expect(onClose).toHaveBeenCalledTimes(3);
    act(() => el.querySelector<HTMLElement>('.ks-entity-sheet')!.click());
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('refuses an address with a tab or a line break in it', async () => {
    const { safeHref } = await import('./model');
    for (const href of ['/\t/evil.test', '/\n/evil.test', 'https://ok.test/\rpath', '\u0000/orders'])
      expect(safeHref(href)).toBeUndefined();
    expect(safeHref('/orders/1')).toBe('/orders/1');
    expect(safeHref('https://wms.test/c/1')).toBe('https://wms.test/c/1');
  });

  it('draws an unsafe address as plain text', () => {
    const bad = 'javascript:alert(1)';
    const el = render(
      panel({
        sections: [
          {
            ...WAREHOUSE,
            content: {
              facts: [{ label: 'Open orders', value: '3', href: bad }],
              rows: [{ id: 'o-1', title: 'SO-1042', href: 'data:text/html,x' }],
              href: '//evil.test',
            },
          },
        ],
        actionHref: () => bad,
      }),
    );
    expect(el.querySelectorAll('a')).toHaveLength(0);
    expect(text(el)).toContain('SO-1042');
    expect(text(el)).toContain('3');
  });

  it('does not report a close the host asked for', () => {
    const onClose = vi.fn();
    const el = render(panel({ onClose, open: false }));
    act(() => {
      el.querySelector('dialog')!.dispatchEvent(new Event('close'));
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('EntityPanelLink', () => {
  const flush = () => act(async () => {});

  it('is a button with the record name that loads the sections when opened', async () => {
    const load = vi.fn(async () => [WAREHOUSE]);
    const el = render(<EntityPanelLink subject={SUBJECT} load={load} />);
    const link = el.querySelector<HTMLButtonElement>('.ks-entity-link')!;
    expect(text(link)).toBe('Acme Products');
    expect(link.getAttribute('aria-haspopup')).toBe('dialog');
    expect(load).not.toHaveBeenCalled();
    act(() => link.click());
    expect(text(el.querySelector('dialog'))).toContain(PANEL_LOADING);
    await flush();
    expect(load).toHaveBeenCalledOnce();
    expect(tabs(el).map(text)).toEqual(['Warehouse']);
  });

  it('shows the failed state when the request fails', async () => {
    const el = render(<EntityPanelLink subject={SUBJECT} load={() => Promise.reject(new Error('down'))} />);
    act(() => el.querySelector<HTMLButtonElement>('.ks-entity-link')!.click());
    await flush();
    expect(text(el.querySelector('dialog'))).toContain(PANEL_FAILED);
  });

  it('asks again on each open and drops an answer that arrives after closing', async () => {
    const answers: ((sections: EntityPanelSection[]) => void)[] = [];
    const load = vi.fn(() => new Promise<EntityPanelSection[]>((resolve) => answers.push(resolve)));
    const el = render(<EntityPanelLink subject={SUBJECT} load={load} />);
    const link = el.querySelector<HTMLButtonElement>('.ks-entity-link')!;
    act(() => link.click());
    act(() => el.querySelector<HTMLButtonElement>('.ks-entity-close')!.click());
    act(() => link.click());
    await act(async () => answers[0]!([WAREHOUSE]));
    expect(text(el.querySelector('dialog'))).toContain(PANEL_LOADING);
    await act(async () => answers[1]!([FINANCIALS]));
    expect(tabs(el).map(text)).toEqual(['Financials']);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('stylesheet and copy', () => {
  const css = fs.readFileSync(path.join(__dirname, 'entity-panel.css'), 'utf8');

  it('uses tokens only: no literal colors, gradients or brand red', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgb\(|hsl\(|gradient\(/);
    expect(css).not.toMatch(/--brand-red|var\(--primary/);
  });

  it('draws the focus ring of the tabs and the body inside them, where scrolling cannot cut it off', () => {
    const inset =
      /\.ks-entity-tab:focus-visible,\s*\.ks-entity-body:focus-visible \{\s*outline-offset: -2px;/;
    expect(css).toMatch(inset);
  });

  it('keeps every sentence free of dashes', () => {
    for (const words of [
      PANEL_EMPTY,
      PANEL_FAILED,
      PANEL_LOADING,
      READ_ONLY_LABEL,
      SECTION_EMPTY,
      SECTION_FAILED,
    ])
      expect(words).not.toMatch(/[\u2012-\u2015]|--/);
  });
});
