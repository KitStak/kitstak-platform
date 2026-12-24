// @vitest-environment jsdom
/** UX-02: one toast for the CRM, Projects, Pulse, Crew and Ledger. */
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster, taskToastId, toast } from './primitives/toast';

let host: HTMLElement;
let root: Root;

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const shown = () => [...document.querySelectorAll('[data-sonner-toast]:not([data-removed="true"])')];
const text = () => shown().map((entry) => entry.textContent);
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-sonner-toast] button')].find(
    (entry) => entry.textContent === label,
  );

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<Toaster />));
});
afterEach(async () => {
  await act(async () => void toast.dismiss());
  // A closed toast stays in the page for its 200 ms exit. Its timer must not outlive the test page.
  await vi.waitFor(async () => {
    await settle();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
  });
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('toast', () => {
  it('shows a message with its detail', async () => {
    toast.success('Deal saved', 'It is in Won.');
    await settle();
    expect(text()).toHaveLength(1);
    expect(text()[0]).toContain('Deal saved');
    expect(text()[0]).toContain('It is in Won.');
  });

  it('runs Undo once, from the button or from the keyboard', async () => {
    const onUndo = vi.fn();
    toast.undo('Board deleted', { onUndo });
    await settle();
    await act(async () => button('Undo')!.click());
    await settle();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(toast.undoLast()).toBe(false);

    toast.undo('Task deleted', { onUndo });
    await settle();
    expect(toast.undoLast()).toBe(true);
    expect(toast.undoLast()).toBe(false);
    await settle();
    expect(onUndo).toHaveBeenCalledTimes(2);
  });

  it('says so when Undo fails', async () => {
    toast.undo('Board deleted', { onUndo: () => Promise.reject(new Error('Someone else changed it.')) });
    await settle();
    await act(async () => button('Undo')!.click());
    await settle();
    expect(text().join(' ')).toContain("Couldn't undo");
    expect(text().join(' ')).toContain('Someone else changed it.');
  });

  it('replaces a toast with the same id, and drops an Undo whose change failed', async () => {
    const id = taskToastId('OPS-6');
    toast.undo('OPS-6 is due today', { id, onUndo: vi.fn() });
    await settle();
    expect(button('Undo')).toBeDefined();
    toast.error("Couldn't save your change", undefined, { id });
    await settle();
    expect(shown()).toHaveLength(1);
    expect(text()[0]).toContain("Couldn't save your change");
    expect(button('Undo')).toBeUndefined();
    expect(toast.undoLast()).toBe(false);
  });

  it('opens a link from its button in a new tab', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    toast.successWithLink('Task made', { label: 'Open PEAK-19', href: 'http://localhost/t/PEAK-19' });
    await settle();
    await act(async () => button('Open PEAK-19')!.click());
    expect(open).toHaveBeenCalledWith('http://localhost/t/PEAK-19', '_blank', 'noopener,noreferrer');
  });
});

it.each(['crew', 'crm', 'ledger', 'projects', 'pulse'])('%s uses this toast and keeps no copy', (app) => {
  const source = readFileSync(`../../apps/${app}/src/components/ui/toast.tsx`, 'utf8');
  expect(source).toContain("from '@kitstak/ui/primitives/toast'");
  expect(source).not.toContain('sonner');
});
