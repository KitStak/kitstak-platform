// @vitest-environment jsdom
/** F-246: a command palette opened with a shortcut gives keyboard focus back when it closes. */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Command } from 'cmdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandDialog } from './command-dialog';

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
  Element.prototype.scrollIntoView = () => undefined;
  // jsdom lays nothing out, and focus only returns to a control that is on screen.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = async (open: boolean) => {
  await React.act(async () =>
    root.render(
      <>
        <input id="search" />
        <CommandDialog open={open} label="Search and commands">
          <Command.Input />
          <Command.List>
            <Command.Item>New task</Command.Item>
          </Command.List>
        </CommandDialog>
      </>,
    ),
  );
  // Radix moves focus back a moment after the dialog is gone.
  await React.act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

describe('CommandDialog', () => {
  it('names the dialog and takes focus, then returns it to where the person was', async () => {
    await show(false);
    const field = document.querySelector<HTMLInputElement>('#search')!;
    field.focus();
    await show(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
      'Search and commands',
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
    await show(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});
