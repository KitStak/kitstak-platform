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
import { VoidLabelsDialog } from '@/components/shipping/void-labels-dialog';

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

describe('the void labels question', () => {
  const row = {
    id: 'l1',
    orderCode: 'SO-1',
    trackingNumber: '1Z999',
    carrier: 'UPS',
    labelCreatedAt: '2026-12-01T10:00:00.000Z',
    labelStatus: 'active',
    packageSeq: 1,
    selected: true,
    voidBlockedReason: null,
  };
  const answer = (body: unknown) =>
    new Response(JSON.stringify({ success: true, data: body }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  function VoidHarness() {
    const [ids, setIds] = React.useState<readonly string[] | null>(null);
    return (
      <>
        <button type="button" onClick={() => setIds(['l1'])}>
          Void
        </button>
        <VoidLabelsDialog ids={ids} onClose={() => setIds(null)} onVoided={() => {}} />
      </>
    );
  }
  const openIt = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<VoidHarness />);
    const opener = screen.getByRole('button', { name: 'Void' });
    opener.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('1Z999');
    return opener;
  };

  afterEach(() => vi.unstubAllGlobals());

  it('gives focus back to its opener on Escape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer({ rows: [row], labelCount: 1, shipmentCount: 1 })),
    );
    const user = userEvent.setup();
    const opener = await openIt(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(panel()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('stays open on Escape while the void is on its way', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        String(url).includes('/preview')
          ? Promise.resolve(answer({ rows: [row], labelCount: 1, shipmentCount: 1 }))
          : new Promise(() => {}),
      ),
    );
    const user = userEvent.setup();
    await openIt(user);
    await user.click(screen.getByRole('button', { name: 'Yes, void' }));
    await user.keyboard('{Escape}');
    expect(panel()).not.toBeNull();
  });
});
