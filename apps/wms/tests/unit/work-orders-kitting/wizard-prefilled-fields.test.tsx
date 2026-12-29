// @vitest-environment jsdom
/**
 * New work order wizard: the pre-filled Kit quantity (1) and Work order code (WO000001) are replaced,
 * not appended to, when the user clicks in and types; and a kit quantity above what the on-hand
 * components can build is called out (the wizard asks to confirm it, it does not block).
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/work-orders',
  useSearchParams: () => new URLSearchParams(),
}));
// The org pickers read the signed-in user through react-query; the code field doesn't need them.
vi.mock('@/components/shared/entity-pickers', () => ({
  WarehouseSelect: () => null,
  ClientSelect: () => null,
  searchPicker: vi.fn(async () => []),
  toOption: (o: unknown) => o,
}));
// The wizard's queries: the next code and the kit (capacity 327); no record (create). The data
// objects are stable across renders, like react-query's.
const NEXT_CODE = { data: { code: 'WO000001' } };
vi.mock('@/lib/query-client', () => ({
  useApiQuery: (_key: unknown, path: string | null) => {
    const data = !path
      ? undefined
      : path.endsWith('/next-code')
        ? NEXT_CODE
        : path.startsWith('/api/kits/')
          ? KIT_RESPONSE
          : undefined;
    return {
      data,
      error: null,
      failureReason: null,
      isPending: !data,
      isFetching: false,
      refetch: vi.fn(),
    };
  },
}));
vi.mock('@/lib/permissions-client', () => ({
  useMe: () => ({ data: undefined, isPending: false }),
  useCan: () => ({ allowed: true }),
}));

import { WizardPills } from '@/components/ui/wizard/wizard-pills';
import { GeneralStep, KitQtyInput, KitStep } from '@/components/work-orders/wizard/wo-wizard-steps';
import { EMPTY_FORM, overBuildWarning, type WoForm } from '@/components/work-orders/wizard/wo-form';
import type { KitDetail } from '@/components/work-orders/wo-client';
import { WorkOrderWizard } from '@/components/work-orders/wizard/work-order-wizard';

function QtyHarness({ onValue }: { readonly onValue: (v: number | null) => void }) {
  const [value, setValue] = React.useState<number | null>(1);
  return (
    <KitQtyInput
      id="requestedQty"
      value={value}
      onChange={(v) => {
        setValue(v);
        onValue(v);
      }}
    />
  );
}

function CodeHarness() {
  const [form, setForm] = React.useState<WoForm>({ ...EMPTY_FORM, code: 'WO000001' });
  return (
    <GeneralStep
      form={form}
      errors={{}}
      onChange={(p) => setForm((f) => ({ ...f, ...p }))}
      lockOrg={false}
      lockCore={false}
    />
  );
}

const KIT: KitDetail = {
  id: 'kit-1',
  sku: 'GIFT-BOX',
  name: 'Gift box',
  clientId: 'client-1',
  kitType: null,
  packType: 'Each',
  imageUrl: null,
  trackLot: false,
  trackExpiry: false,
  trackProductionDate: false,
  onHandQty: 0,
  netKittingCapacity: 327,
  components: [
    {
      productId: 'box',
      sku: 'BOX',
      barcode: null,
      name: 'Box',
      packType: 'Each',
      bomQty: 3,
      freeQty: 990,
      onHandQty: 990,
      trackLot: false,
      trackExpiry: false,
      trackProductionDate: false,
    },
  ],
};

const KIT_RESPONSE = { data: KIT };

function kitStep(requestedQty: number, lockCore = false) {
  return (
    <KitStep
      form={{
        ...EMPTY_FORM,
        warehouseId: 'wh-1',
        clientId: 'client-1',
        kitProductId: KIT.id,
        kitSku: KIT.sku,
        requestedQty,
      }}
      errors={{}}
      onChange={() => undefined}
      kit={KIT}
      kitLoading={false}
      lockCore={lockCore}
      onEditSource={() => undefined}
      assigning={false}
      onAssigning={() => undefined}
    />
  );
}

describe('pre-filled wizard fields replace their default on click + type', () => {
  it('Kit quantity: clicking the default 1 and typing 130 gives 130, not 1130', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<QtyHarness onValue={onValue} />);
    const input = screen.getByRole<HTMLInputElement>('textbox');
    await user.click(input);
    await user.keyboard('130');
    expect(input.value).toBe('130');
    expect(onValue).toHaveBeenLastCalledWith(130);
  });

  it('Kit quantity: tabbing in selects the value too', async () => {
    const user = userEvent.setup();
    render(<QtyHarness onValue={() => undefined} />);
    await user.tab();
    await user.keyboard('25');
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('25');
  });

  it('Kit quantity: a second click inside the focused field places the caret (no re-select)', async () => {
    const user = userEvent.setup();
    render(<QtyHarness onValue={() => undefined} />);
    const input = screen.getByRole<HTMLInputElement>('textbox');
    await user.click(input);
    await user.keyboard('13');
    await user.click(input);
    await user.keyboard('0');
    expect(input.value).toBe('130');
  });

  it('Work order code: clicking the suggested WO000001 and typing replaces it', async () => {
    const user = userEvent.setup();
    render(<CodeHarness />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /work order code/i });
    await user.click(input);
    await user.keyboard('KIT-130');
    expect(input.value).toBe('KIT-130');
  });
});

describe('kit quantity above what the components can build', () => {
  it('overBuildWarning names the requested and buildable kits', () => {
    expect(overBuildWarning(1130, 327)).toBe(
      '1,130 kits is more than the 327 the usable component stock can build',
    );
    expect(overBuildWarning(327, 327)).toBeNull();
    expect(overBuildWarning(1, 5)).toBeNull();
    // Invalid quantities show their own field error instead.
    expect(overBuildWarning(null, 327)).toBeNull();
    expect(overBuildWarning(0, 0)).toBeNull();
    expect(overBuildWarning(1.5, 0)).toBeNull();
    // No kit loaded yet: nothing to compare with.
    expect(overBuildWarning(1130, null)).toBeNull();
  });

  it('the Kit step warns when 1,130 kits are asked for and only 327 can be built', () => {
    render(kitStep(1130));
    expect(screen.getByText('More kits than the stock can build')).toBeTruthy();
    expect(
      screen.getByText(/1,130 kits is more than the 327 the usable component stock can build/),
    ).toBeTruthy();
  });

  it('Next on the Kit step asks to confirm 1,130 kits; Change quantity stays, Continue moves on', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkOrderWizard
          open
          onOpenChange={() => undefined}
          mode="create"
          prefill={{
            warehouseId: 'wh-1',
            clientId: 'client-1',
            kitProductId: KIT.id,
            kitSku: KIT.sku,
            requestedQty: 1130,
          }}
        />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('combobox', { name: /work order type/i }));
    await user.click(await screen.findByRole('option', { name: /Work Order with Picking/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('More kits than the stock can build')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Build more kits than the stock allows?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Change quantity' }));
    await waitFor(() => expect(screen.queryByText('Build more kits than the stock allows?')).toBeNull());
    expect(screen.getByText('More kits than the stock can build')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.queryByText('More kits than the stock can build')).toBeNull());
    expect(screen.getByRole('textbox', { name: /kitting instructions/i })).toBeTruthy();
  });

  it('no warning within capacity, or on a locked work order', () => {
    const { unmount } = render(kitStep(300));
    expect(screen.queryByText('More kits than the stock can build')).toBeNull();
    unmount();
    render(kitStep(1130, true));
    expect(screen.queryByText('More kits than the stock can build')).toBeNull();
  });
});

describe('leaving a field just before the wizard closes (F-251)', () => {
  it('checks nothing once the wizard is gone', async () => {
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkOrderWizard
          open
          onOpenChange={() => undefined}
          mode="create"
          prefill={{ warehouseId: 'wh-1', clientId: 'client-1', kitProductId: KIT.id, kitSku: KIT.sku }}
        />
      </QueryClientProvider>,
    );
    fireEvent.blur(screen.getByRole('textbox', { name: /work order code/i }));
    unmount();
    const looked = vi.spyOn(document, 'activeElement', 'get');
    // The check waits 120 ms for focus to land.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(looked).not.toHaveBeenCalled();
  });
});

describe('the step list names the current step (UX-01)', () => {
  const current = () =>
    [...document.querySelectorAll('nav[aria-label="Steps"] [aria-current="step"]')].map((e) => e.textContent);

  it('follows the work order wizard, also while the step has an error', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkOrderWizard
          open
          onOpenChange={() => undefined}
          mode="create"
          prefill={{ warehouseId: 'wh-1', clientId: 'client-1', kitProductId: KIT.id, kitSku: KIT.sku }}
        />
      </QueryClientProvider>,
    );
    expect(current()).toEqual(['1.General']);
    // No work order type yet: Next stays on General and marks it.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(current()).toEqual(['1.General']);
    await user.click(screen.getByRole('combobox', { name: /work order type/i }));
    await user.click(await screen.findByRole('option', { name: /Work Order with Picking/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(current()).toEqual(['2.Kit']));
  });

  it('marks a current step that needs attention, and only that one', () => {
    render(
      <WizardPills
        onSelect={() => undefined}
        steps={[
          { key: 'a', label: 'General', status: 'complete', current: false, clickable: true },
          { key: 'b', label: 'Kit', status: 'attention', current: true, clickable: true },
          { key: 'c', label: 'Other', status: 'attention', current: false, clickable: true },
        ]}
      />,
    );
    expect(current()).toEqual(['2.Kit']);
  });
});
