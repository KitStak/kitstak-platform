import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui';
import { ViewToolbar, ViewToolbarSlot } from './view-shell';

let host: HTMLDivElement;
let slot: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  slot = document.createElement('div');
  document.body.append(host, slot);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  slot.remove();
});

const toolbar: ReactNode = (
  <TooltipProvider>
    <ViewToolbar search="" onSearch={() => undefined} searchLabel="Search deals" />
  </TooltipProvider>
);
const toolbarIn = (element: HTMLElement) => element.querySelector('[data-testid="view-toolbar"]');

describe('ViewToolbar', () => {
  it('sits in the view when there is no host', () => {
    act(() => root.render(toolbar));
    expect(toolbarIn(host)).not.toBeNull();
  });

  it('draws nothing until the host exists, then draws there only', () => {
    act(() => root.render(<ViewToolbarSlot value={null}>{toolbar}</ViewToolbarSlot>));
    expect(toolbarIn(host)).toBeNull();
    act(() => root.render(<ViewToolbarSlot value={slot}>{toolbar}</ViewToolbarSlot>));
    expect(toolbarIn(host)).toBeNull();
    expect(toolbarIn(slot)).not.toBeNull();
  });

  it('keeps search focus when the view re-renders', () => {
    act(() => root.render(<ViewToolbarSlot value={slot}>{toolbar}</ViewToolbarSlot>));
    const input = slot.querySelector('input');
    input?.focus();
    act(() => root.render(<ViewToolbarSlot value={slot}>{toolbar}</ViewToolbarSlot>));
    expect(document.activeElement).toBe(input);
  });
});
