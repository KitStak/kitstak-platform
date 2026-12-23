// @vitest-environment jsdom
/** UX-01: closing a Portal dialog gives keyboard focus back to the control that opened it. */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

function Harness({ onCloseAutoFocus }: { readonly onCloseAutoFocus?: (event: Event) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button id="elsewhere">Elsewhere</button>
      <button id="opener" onClick={() => setOpen(true)}>
        Invite people
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Invite people</DialogTitle>
          <DialogDescription>They get an email.</DialogDescription>
          <input id="email" autoFocus />
        </DialogContent>
      </Dialog>
    </>
  );
}

const openAndEscape = async () => {
  const opener = document.getElementById('opener')!;
  opener.focus();
  await act(async () => opener.click());
  expect(document.activeElement?.id).toBe('email');
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
};

it('gives focus back to the button that opened the dialog', async () => {
  await act(async () => root.render(<Harness />));
  await openAndEscape();
  expect(document.activeElement?.id).toBe('opener');
});

it('lets a dialog name another place for focus', async () => {
  const elsewhere = (event: Event) => {
    event.preventDefault();
    document.getElementById('elsewhere')!.focus();
  };
  await act(async () => root.render(<Harness onCloseAutoFocus={elsewhere} />));
  await openAndEscape();
  expect(document.activeElement?.id).toBe('elsewhere');
});
