// @vitest-environment jsdom
/**
 * UX-01: Cancel in a WMS drawer asks about typed work, like the drawer's ×, Escape and a link. The
 * Drawer holds the one question; `DrawerCancel` and `useDrawerDirty` are how a form reaches it.
 */
import '../foundation-f4b/dom-shims';
import { globSync, readFileSync } from 'node:fs';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
}));

const answers = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: (key: readonly string[]) => {
    const data = answers.current[key[0]!];
    return {
      data: data === undefined ? undefined : { data },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
  },
}));

import { Form, useZodForm } from '@/components/ui/form';
import { DrawerFooter } from '@/components/inventory/inventory-form-kit';
import { z } from 'zod';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Drawer } from '@/components/ui/drawer';
import { DrawerCancel, useDrawerDirty } from '@/components/ui/drawer-cancel';
import { UNSAVED_TITLE } from '@/components/ui/unsaved-changes';
import { CreateKitDialog } from '@/components/work-orders/create-kit-dialog';
import { DisassembleDialog } from '@/components/work-orders/disassemble-dialog';
import { QueryProvider } from '@/lib/query-client';

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const asked = () => screen.queryByText(UNSAVED_TITLE) !== null;

beforeEach(() => {
  answers.current = {};
});

/** Cancel asks, Stay keeps the text, Leave closes. */
async function asksAndKeeps(field: HTMLInputElement, onOpenChange: ReturnType<typeof vi.fn>) {
  const typed = field.value;
  await press('Cancel');
  expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
  await press('Stay');
  await waitFor(() => expect(asked()).toBe(false));
  expect(field.value).toBe(typed);
  await press('Cancel');
  await screen.findByText(UNSAVED_TITLE);
  await press('Leave');
  expect(onOpenChange).toHaveBeenCalledOnce();
}

describe('the rule', () => {
  function Form({ dirty, onCancel }: { readonly dirty: boolean; readonly onCancel: () => void }) {
    useDrawerDirty(dirty);
    return <DrawerCancel onCancel={onCancel} />;
  }

  it('a form that reports unsaved changes makes × and Cancel ask; without them both close at once', async () => {
    const onOpenChange = vi.fn();
    const onCancel = vi.fn();
    const show = (dirty: boolean) => (
      <Drawer open onOpenChange={onOpenChange} title="Vendor">
        <Form dirty={dirty} onCancel={onCancel} />
      </Drawer>
    );
    const { rerender } = render(show(true));
    for (const way of ['Close', 'Cancel']) {
      await press(way);
      expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
      await press('Stay');
      await waitFor(() => expect(asked()).toBe(false));
    }
    expect(onCancel).not.toHaveBeenCalled();
    rerender(show(false));
    await press('Cancel');
    expect(onCancel).toHaveBeenCalledOnce();
    await press('Close');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(asked()).toBe(false);
  });

  it('works from the footer, and forgets a form that is gone', async () => {
    const onOpenChange = vi.fn();
    const show = (form: React.ReactNode) => (
      <Drawer
        open
        onOpenChange={onOpenChange}
        title="Vendor"
        footer={<DrawerCancel onCancel={() => onOpenChange(false)} />}
      >
        {form}
      </Drawer>
    );
    const Typed = () => {
      useDrawerDirty(true);
      return null;
    };
    const { rerender } = render(show(<Typed />));
    await press('Cancel');
    expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
    await press('Stay');
    await waitFor(() => expect(asked()).toBe(false));
    rerender(show(null));
    await press('Cancel');
    expect(onOpenChange).toHaveBeenCalledOnce();
  });

  it('a dialog opened from a drawer with unsaved changes closes itself, not the drawer', async () => {
    const onOpenChange = vi.fn();
    const closeDialog = vi.fn();
    render(
      <Drawer open dirty onOpenChange={onOpenChange} title="Customer">
        <Dialog open>
          <DialogContent hideClose>
            <DrawerCancel onCancel={closeDialog} />
          </DialogContent>
        </Dialog>
      </Drawer>,
    );
    await press('Cancel');
    expect(closeDialog).toHaveBeenCalledOnce();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(asked()).toBe(false);
  });
});

describe('Build kits', () => {
  const workOrder = {
    workOrder: {
      id: 'wo1',
      type: 'Work Order without Picking',
      warehouseId: 'w1',
      clientId: 'c1',
      kitProductId: 'k1',
      quantity: 5,
      builtQty: 0,
      outputLocationId: 'l1',
      outputLot: null,
      outputExpiry: null,
      actualStartAt: null,
    },
    kit: { id: 'k1', sku: 'KIT-1', name: 'Kit', packType: 'Each' },
    outputLocationCode: 'A-01',
    components: [],
    tasks: [],
    receipts: [],
  };
  const show = (onOpenChange: (open: boolean) => void) => {
    answers.current = { 'work-order': workOrder };
    render(
      <QueryProvider>
        <CreateKitDialog open onOpenChange={onOpenChange} workOrderId="wo1" />
      </QueryProvider>,
    );
  };

  it('closes at once when only the work order filled it in', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    await press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(asked()).toBe(false);
  });

  it('asks once something was scanned', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    const scan = screen.getAllByRole<HTMLInputElement>('textbox')[0]!;
    await userEvent.type(scan, 'A-0');
    await asksAndKeeps(scan, onOpenChange);
  });
});

describe('Disassemble kit', () => {
  const show = (onOpenChange: (open: boolean) => void) =>
    render(
      <QueryProvider>
        <DisassembleDialog
          open
          onOpenChange={onOpenChange}
          workOrderId={null}
          stockPrefill={{ warehouseId: 'w1', clientId: 'c1', kitProductId: 'k1', kitLabel: 'KIT-1' }}
        />
      </QueryProvider>,
    );

  it('closes at once when only the kit filled it in', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    await press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks once a quantity was typed', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    const qty = screen.getAllByDisplayValue<HTMLInputElement>('1')[0]!;
    await userEvent.type(qty, '2');
    await asksAndKeeps(qty, onOpenChange);
  });
});

describe('the inventory drawers', () => {
  const schema = z.object({ note: z.string() });
  function InventoryForm({ onClose, moved }: { readonly onClose: () => void; readonly moved?: boolean }) {
    const form = useZodForm(schema, { note: '' });
    return (
      <Form form={form} onSubmit={() => {}}>
        <input aria-label="Note" {...form.register('note')} />
        <DrawerFooter submitLabel="Save" onCancel={onClose} pending={false} dirty={moved} />
      </Form>
    );
  }
  const show = (onOpenChange: (open: boolean) => void, moved?: boolean) =>
    render(
      <Drawer open onOpenChange={onOpenChange} title="Add inventory">
        <InventoryForm onClose={() => onOpenChange(false)} moved={moved} />
      </Drawer>,
    );

  it('close at once when nothing was typed', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    await press('Cancel');
    expect(onOpenChange).toHaveBeenCalledOnce();
    expect(asked()).toBe(false);
  });

  it('ask once a field was typed in', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange);
    const note = screen.getByRole<HTMLInputElement>('textbox', { name: 'Note' });
    await userEvent.type(note, 'Recount');
    await asksAndKeeps(note, onOpenChange);
  });

  it('ask for a change kept outside the fields, such as one row with its own destination', async () => {
    const onOpenChange = vi.fn();
    show(onOpenChange, true);
    await press('Cancel');
    expect(await screen.findByText(UNSAVED_TITLE)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it.each(['quantity', 'change-attributes', 'add-inventory', 'transfer-product'])(
    '%s uses that footer',
    (name) => {
      expect(readFileSync(`src/components/inventory/${name}-drawer.tsx`, 'utf8')).toContain('<DrawerFooter');
    },
  );
});

/**
 * Every screen with a Drawer: a Cancel in it is a `DrawerCancel` (or closes through `useDrawerClose`).
 * Listed here with the reason: the ones that hold nothing typed, or that belong to something else.
 */
const PLAIN_CANCEL: Readonly<Record<string, string>> = {
  'facility/mobile-carts/mobile-cart-wizard.tsx': 'closes the small add form inside the wizard step',
  'facility/mobile-carts/mobile-carts-page.tsx': 'belongs to dialogs on the page, not to its drawer',
  'kits/kit-build-preview-drawer.tsx': 'a preview: one number, nothing is saved',
  'orders/bulk/order-modals.tsx': 'belongs to dialogs, not to the drawer in the file',
  'receiving/po-detail-page.tsx': 'cancels a receipt, it does not leave a form',
  'shared/order-picker-drawer.tsx': 'a pick list, nothing is typed but the search',
  'shipment-plans/plan-order-picker.tsx': 'a pick list, nothing is typed but the search',
  'tasks/task-actions.tsx': 'belongs to dialogs, not to the drawer in the file',
  'ui/wizard/wizard.tsx': 'asks by itself (wizard-cancel.test.tsx)',
  'work-orders/wizard/work-order-wizard.tsx': 'asks by itself through the same request as its ×',
};

describe('every drawer screen', () => {
  const screens = globSync('src/components/**/*.tsx').filter((file) =>
    /<Drawer[\s>]/.test(readFileSync(file, 'utf8')),
  );
  const plain = (source: string) =>
    [
      ...source.matchAll(
        /<Button\b(?:(?!<\/Button>)[\s\S])*?>\s*(?:Cancel|\{[^{}]*'Cancel'\})\s*<\/Button>/g,
      ),
    ].map((match) => match[0]);

  it('has no plain Cancel but the listed ones', () => {
    expect(screens.length).toBeGreaterThan(30);
    const found = screens
      .filter((file) => {
        const source = readFileSync(file, 'utf8');
        return plain(source).length > 0 && !/= useDrawerClose\(\)/.test(source);
      })
      .map((file) => file.replace('src/components/', ''));
    expect(found.sort()).toEqual(Object.keys(PLAIN_CANCEL).sort());
  });
});
