// @vitest-environment jsdom
/**
 * UX-01: closing a WMS dialog, drawer or confirm question gives keyboard focus back to the control
 * that opened it. They all open from state, so Radix alone dropped focus to the top of the page.
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/test/path',
  useSearchParams: () => new URLSearchParams(),
}));

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogBody, DialogContent, DialogHeader } from '@/components/ui/dialog';
import { Drawer } from '@/components/ui/drawer';
import { Tooltip } from '@/components/ui/tooltip';

type Kind = 'dialog' | 'drawer' | 'confirm';

function Harness({ kind }: { readonly kind: Kind }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button">First on the page</button>
      <Tooltip content="Change this row" delayDuration={0}>
        <button type="button" onClick={() => setOpen(true)}>
          Edit
        </button>
      </Tooltip>
      {kind === 'dialog' ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader title="Edit the row" />
            <DialogBody>
              <input aria-label="Name" autoFocus />
            </DialogBody>
          </DialogContent>
        </Dialog>
      ) : kind === 'drawer' ? (
        <Drawer open={open} onOpenChange={setOpen} title="Edit the row">
          <input aria-label="Name" />
        </Drawer>
      ) : (
        <ConfirmDialog open={open} onOpenChange={setOpen} title="Delete the row?" onConfirm={() => {}} />
      )}
    </>
  );
}

beforeEach(() => {
  // jsdom draws nothing, so every element would look hidden. Here every element is on screen.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
});
afterEach(() => vi.restoreAllMocks());

const panel = () => document.querySelector('[role="dialog"], [role="alertdialog"]');

describe.each<Kind>(['dialog', 'drawer', 'confirm'])('a WMS %s', (kind) => {
  it('gives focus back to its opener on Escape, with the opener tooltip closed', async () => {
    const user = userEvent.setup();
    render(<Harness kind={kind} />);
    const opener = screen.getByRole('button', { name: 'Edit' });
    opener.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(panel()!.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(panel()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

it('starts a drawer in its first field and a confirm question on the safe answer', async () => {
  const user = userEvent.setup();
  const { unmount } = render(<Harness kind="drawer" />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' })));
  unmount();
  render(<Harness kind="confirm" />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'No' })));
});
