// @vitest-environment jsdom
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/test/path',
  useSearchParams: () => new URLSearchParams(),
}));

import { Drawer, escapeBelongsToInnerControl } from '@/components/ui/drawer';
import { Dropdown, DropdownItem } from '@/components/ui/dropdown';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Select } from '@/components/ui/select';

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Bravo' },
];

function Harness({ dirty, onOpenChange }: { dirty: boolean; onOpenChange: (o: boolean) => void }) {
  const [combo, setCombo] = React.useState<string | null>(null);
  const [sel, setSel] = React.useState<string | null>(null);
  const [date, setDate] = React.useState<Date | null>(null);
  return (
    <Drawer open onOpenChange={onOpenChange} title="Edit" dirty={dirty}>
      <Combobox aria-label="Combo" options={OPTIONS} value={combo} onChange={setCombo} />
      <Select aria-label="Sel" options={OPTIONS} value={sel} onChange={setSel} />
      <DatePicker aria-label="Date" value={date} onChange={setDate} />
    </Drawer>
  );
}

describe('Drawer Escape (F-95)', () => {
  it('Escape in an open combobox only closes the list', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness dirty onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Combo' }));
    expect(await screen.findByRole('listbox')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull());
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('Escape in an open select only closes the select', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness dirty onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('combobox', { name: 'Sel' }));
    expect(await screen.findByRole('option', { name: 'Alpha' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull());
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('Escape in an open date picker only closes the calendar', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness dirty onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(await screen.findByRole('grid')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('Escape in a non-Radix dropdown closes the dropdown, not the drawer', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <Drawer open onOpenChange={onOpenChange} title="Edit" dirty>
        <Dropdown trigger={() => <button type="button">More</button>}>
          <DropdownItem>First action</DropdownItem>
        </Dropdown>
      </Drawer>,
    );
    await user.click(screen.getByText('More'));
    expect(screen.getByText('First action')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByText('First action')).toBeNull());
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The next Escape belongs to the drawer again: dirty, so it asks first.
    await user.keyboard('{Escape}');
    expect(await screen.findByText('You have unsaved changes')).toBeTruthy();
  });

  it('dirty drawer: Escape with no popup open asks before closing', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness dirty onOpenChange={onOpenChange} />);
    await user.keyboard('{Escape}');
    expect(await screen.findByText('You have unsaved changes')).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('leaves Escape to an open popup owner or an IME composition', () => {
    const owner = document.createElement('div');
    owner.innerHTML =
      '<input role="combobox" aria-expanded="true" id="c1" /><button aria-expanded="true" id="d1">Section</button><button aria-haspopup="menu" aria-expanded="true" id="m1">Menu</button>';
    document.body.append(owner);
    const at = (id: string, isComposing = false) =>
      escapeBelongsToInnerControl({ target: document.getElementById(id), isComposing });
    expect(at('c1')).toBe(true);
    expect(at('m1')).toBe(true);
    // A plain disclosure (collapsible section) is not a popup: Escape still closes the drawer.
    expect(at('d1')).toBe(false);
    expect(at('d1', true)).toBe(true);
    owner.remove();
  });

  it('clean drawer: Escape closes it with no prompt', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness dirty={false} onOpenChange={onOpenChange} />);
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
  });
});
