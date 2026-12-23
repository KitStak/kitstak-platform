// @vitest-environment jsdom
/**
 * The menu and sideways scroll primitives every app shares (UX-02). The apps re-export these, so
 * one test covers what a person sees in all of them.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MenuItemBody,
} from './primitives/dropdown-menu';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from './primitives/context-menu';
import { ScrollX } from './primitives/scroll-x';

it('draws a menu row with its icon, description and shortcut, and hides the shortcut on touch', () => {
  const html = renderToStaticMarkup(
    <MenuItemBody icon={<svg data-icon />} description="One thing to do" shortcut="C">
      New task
    </MenuItemBody>,
  );
  expect(html).toContain('New task');
  expect(html).toContain('One thing to do');
  expect(html).toContain('data-icon');
  expect(html).toMatch(/pointer-coarse:hidden[^>]*>C</);
});

it('opens a dropdown menu with rows a person can pick', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>Create</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem data-testid="row-task">New task</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled>New program</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      );
    });
    const rows = [...document.querySelectorAll('[role="menuitem"]')];
    expect(rows.map((row) => row.textContent)).toEqual(['New task', 'New program']);
    expect(rows[1]!.getAttribute('aria-disabled')).toBe('true');
    expect(document.querySelector('[role="separator"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="row-task"]')).toBe(rows[0]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps a context menu closed until it is asked for, with its trigger in the page', () => {
  const html = renderToStaticMarkup(
    <ContextMenu>
      <ContextMenuTrigger>
        <span>Row 1</span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem>Rename</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>,
  );
  expect(html).toContain('Row 1');
  expect(html).not.toContain('Rename');
});

it('wraps wide content in a region that scrolls sideways', () => {
  const html = renderToStaticMarkup(
    <ScrollX label="Jobs">
      <table />
    </ScrollX>,
  );
  expect(html).toContain('<table');
  expect(html).toMatch(/overflow-x-auto/);
});
