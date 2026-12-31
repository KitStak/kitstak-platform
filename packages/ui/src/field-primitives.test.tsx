// @vitest-environment jsdom
/**
 * Text boxes, select, combobox, date picker and table, shared by the CRM, Projects, Pulse, Crew and
 * Ledger (UX-02). The apps re-export these, so one test covers what a person meets in all five.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Combobox } from './primitives/combobox';
import { Calendar, DatePicker, RangeCalendar } from './primitives/date-picker';
import { Field, Input, SearchInput } from './primitives/input';
import { Select } from './primitives/select';
import { Table, TableBody, TableCell, TablePagination, TableRow } from './primitives/table';

const FRUIT = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
];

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
  Element.prototype.scrollIntoView = () => {};
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (node: ReactNode) => act(async () => root.render(node));
const click = (element: Element | null | undefined) =>
  act(async () => {
    if (!element) throw new Error('Nothing to click');
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (entry) => entry.getAttribute('aria-label') === name || entry.textContent === name,
  );

describe('Field', () => {
  it('ties the label and the error to the box, and the error takes the place of the hint', async () => {
    const field = (error: string | null) => (
      <Field label="Vendor" hint="As on the bill" error={error}>
        {({ inputId, describedBy, invalid }) => (
          <Input id={inputId} aria-describedby={describedBy} aria-invalid={invalid} />
        )}
      </Field>
    );
    await show(field(null));
    const input = host.querySelector('input')!;
    expect(host.querySelector('label')!.htmlFor).toBe(input.id);
    const describes = () => document.getElementById(input.getAttribute('aria-describedby')!)?.textContent;
    expect(describes()).toBe('As on the bill');
    await show(field('Enter a vendor'));
    expect(describes()).toBe('Enter a vendor');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Enter a vendor');
    expect(host.textContent).not.toContain('As on the bill');
  });
});

describe('SearchInput', () => {
  it('clears the text on Escape', async () => {
    const changed = vi.fn();
    await show(<SearchInput value="kit" onValueChange={changed} aria-label="Search" />);
    await act(async () => {
      host
        .querySelector('input')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(changed).toHaveBeenCalledWith('');
  });

  it('keeps the text on Escape inside a panel that Escape closes', async () => {
    const changed = vi.fn();
    const closed = vi.fn();
    await show(
      <SearchInput
        value="kit"
        onValueChange={changed}
        onEscape={closed}
        escapeClears={false}
        aria-label="Search"
      />,
    );
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      host.querySelector('input')!.dispatchEvent(press);
    });
    expect(changed).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledOnce();
    expect(press.defaultPrevented).toBe(true);
  });
});

describe('Select', () => {
  it('shows the picked label and marks an error for screen readers', async () => {
    await show(
      <Select
        value="b"
        onValueChange={() => {}}
        options={FRUIT}
        aria-label="Fruit"
        invalid
        data-testid="fruit"
      />,
    );
    const trigger = host.querySelector('[data-testid="fruit"]')!;
    expect(trigger.getAttribute('aria-label')).toBe('Fruit');
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expect(trigger.textContent).toContain('Banana');
  });
});

describe('Combobox', () => {
  it('picks an option, and tells the app what was searched for', async () => {
    const picked = vi.fn();
    const searched = vi.fn();
    await show(
      <Combobox
        value={null}
        onValueChange={picked}
        onQueryChange={searched}
        options={FRUIT}
        aria-label="Fruit"
      />,
    );
    await click(host.querySelector('[role="combobox"]'));
    await type(document.querySelector<HTMLInputElement>('[cmdk-input]')!, 'ban');
    expect(searched).toHaveBeenLastCalledWith('ban');
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(['Banana']);
    await click(options[0]);
    expect(picked).toHaveBeenCalledWith('b');
    expect(searched).toHaveBeenLastCalledWith('');
  });
});

describe('DatePicker', () => {
  it('shows the day, and offers to clear it only when the box can be empty', async () => {
    const changed = vi.fn();
    const day = new Date(2026, 2, 4);
    await show(<DatePicker value={day} onChange={changed} clearable={false} aria-label="Due" />);
    expect(button('Due')!.textContent).toMatch(/4/);
    expect(button('Clear date')).toBeUndefined();
    await show(<DatePicker value={day} onChange={changed} clearable aria-label="Due" />);
    await click(button('Clear date'));
    expect(changed).toHaveBeenCalledWith(null);
  });

  it('greys out the days after the last day allowed', async () => {
    const day = new Date(2026, 2, 4);
    await show(<DatePicker value={day} onChange={() => {}} maxDate={day} aria-label="Due" />);
    await click(button('Due'));
    const cell = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="grid"] button')].find(
        (entry) => entry.textContent === text,
      )!;
    expect(cell('3').disabled).toBe(false);
    expect(cell('20').disabled).toBe(true);
  });

  it('starts the week on Monday, and on Sunday when the app asks for it', async () => {
    const day = new Date(2026, 2, 4);
    const firstDay = () => document.querySelector('[role="grid"] th')!.getAttribute('aria-label');
    await show(<Calendar selected={day} onSelect={() => {}} />);
    expect(firstDay()).toBe('Monday');
    await show(<Calendar selected={day} onSelect={() => {}} weekStartsOn={0} />);
    expect(firstDay()).toBe('Sunday');
    await show(<RangeCalendar selected={{ from: day }} onSelect={() => {}} weekStartsOn={0} />);
    expect(firstDay()).toBe('Sunday');
    await show(<DatePicker value={day} onChange={() => {}} weekStartsOn={0} aria-label="Due" />);
    await click(button('Due'));
    expect(firstDay()).toBe('Sunday');
  });
});

describe('Table', () => {
  it('sits in a named scroll region, unless it is told not to', async () => {
    const table = (scroll?: boolean) => (
      <Table aria-label="Bills" scroll={scroll}>
        <TableBody>
          <TableRow>
            <TableCell>1</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    await show(table());
    expect(host.firstElementChild!.tagName).not.toBe('TABLE');
    await show(table(false));
    expect(host.firstElementChild!.tagName).toBe('TABLE');
  });

  it('pages forward and back, and stops at the ends', async () => {
    const paged = vi.fn();
    await show(<TablePagination page={1} pageCount={2} total={1200} onPageChange={paged} />);
    expect(host.textContent).toContain('Total: 1,200');
    expect((button('Previous page') as HTMLButtonElement).disabled).toBe(true);
    await click(button('Next page'));
    expect(paged).toHaveBeenCalledWith(2);
    await show(<TablePagination page={2} pageCount={2} total={1200} onPageChange={paged} />);
    expect((button('Next page') as HTMLButtonElement).disabled).toBe(true);
  });
});
