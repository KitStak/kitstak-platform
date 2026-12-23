// @vitest-environment jsdom
/**
 * One dialog and one side panel for every app (UX-01, UX-02): a dialog opened from state hands
 * keyboard focus back to the control that opened it, and a confirm question can carry a field.
 */
import { readFileSync } from 'node:fs';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfirmDialog, Dialog, DialogBody, DialogContent, DialogHeader } from './primitives/dialog';
import { Drawer, DrawerContent } from './primitives/drawer';
import { TooltipProvider } from './primitives/tooltip';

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
  // jsdom draws nothing, so every element would look hidden. Here every element is on screen.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Opened({ kind }: { readonly kind: 'dialog' | 'drawer' }) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider>
      <button data-testid="opener" onClick={() => setOpen(true)}>
        Rename
      </button>
      {kind === 'dialog' ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader title="Rename the job" />
            <DialogBody>
              <input data-testid="field" autoFocus />
            </DialogBody>
          </DialogContent>
        </Dialog>
      ) : (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent title="Job details">
            <input data-testid="field" />
          </DrawerContent>
        </Drawer>
      )}
    </TooltipProvider>
  );
}

const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const pressEscape = () =>
  act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // Radix hands focus back on a timer after the panel is gone.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it.each(['dialog', 'drawer'] as const)(
  'gives focus back to the button that opened a %s from state',
  async (kind) => {
    await act(async () => root.render(<Opened kind={kind} />));
    const opener = byTest('opener')!;
    opener.focus();
    await act(async () => opener.click());
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => byTest('field')!.focus());
    await pressEscape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  },
);

it('starts a side panel with a form in its first field', async () => {
  await act(async () => root.render(<Opened kind="drawer" />));
  byTest('opener')!.focus();
  await act(async () => byTest('opener')!.click());
  expect(document.activeElement).toBe(byTest('field'));
});

it.each(['crew', 'crm', 'ledger', 'projects', 'pulse'])(
  '%s uses this side panel and keeps no copy',
  (app) => {
    const source = readFileSync(`../../apps/${app}/src/components/ui/drawer.tsx`, 'utf8');
    expect(source).toContain("from '@kitstak/ui/primitives/drawer'");
    expect(source).not.toContain('@radix-ui');
  },
);

it('shows a field between a confirm question and its buttons', async () => {
  const confirm = vi.fn();
  await act(async () =>
    root.render(
      <TooltipProvider>
        <ConfirmDialog
          open
          onOpenChange={() => {}}
          title="Send it back?"
          description="The person who sent it is told."
          confirmLabel="Send back"
          onConfirm={confirm}
        >
          <textarea data-testid="note" />
        </ConfirmDialog>
      </TooltipProvider>,
    ),
  );
  expect(byTest('note')).toBeTruthy();
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Send back')!;
  await act(async () => button.click());
  expect(confirm).toHaveBeenCalledTimes(1);
});
