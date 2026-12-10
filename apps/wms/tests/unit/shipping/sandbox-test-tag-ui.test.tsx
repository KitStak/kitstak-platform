// @vitest-environment jsdom
/**
 * F-61 follow-up: End of Day manifest rows and the return label carrier picker show the same
 * "Test label" tag as Carrier shipment details when the carrier account is the KitStak Sandbox.
 */
import '../foundation-f4a/dom-shims';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CarrierOption } from '@/components/returns/return-types';

const carriers: CarrierOption[] = [
  {
    key: 'sbx|UPS',
    connectionId: 'sbx',
    connectionName: 'BG-TEST Sandbox Carrier',
    carrierCode: 'UPS',
    isSandbox: true,
    services: [{ id: 'g', name: 'UPS Ground', serviceCode: '03', transitDays: 3 }],
  },
  {
    key: 'ups|UPS',
    connectionId: 'ups',
    connectionName: 'Main UPS',
    carrierCode: 'UPS',
    isSandbox: false,
    services: [{ id: 'g2', name: 'UPS Ground', serviceCode: '03', transitDays: 3 }],
  },
];

vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: () => ({ data: { data: carriers }, isPending: false, error: null, refetch: vi.fn() }),
}));

import { EodCarrierCell } from '@/components/shipping/end-of-day-page';
import { EMPTY_LABEL, ReturnLabelFields } from '@/components/returns/return-label-fields';

describe('End of Day carrier cell', () => {
  it('tags a sandbox manifest as a test', () => {
    render(
      <EodCarrierCell
        row={{ carrierCode: 'UPS', carrierName: 'BG-TEST Sandbox Carrier', isSandbox: true }}
      />,
    );
    expect(screen.getByText('BG-TEST Sandbox Carrier')).toBeTruthy();
    expect(screen.getByText('Test label')).toBeTruthy();
  });

  it('leaves a real carrier manifest untagged', () => {
    render(<EodCarrierCell row={{ carrierCode: 'UPS', carrierName: 'Main UPS', isSandbox: false }} />);
    expect(screen.getByText('Main UPS')).toBeTruthy();
    expect(screen.queryByText('Test label')).toBeNull();
  });
});

describe('Return label carrier picker', () => {
  it('tags the sandbox account in the list and in the chosen value', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ReturnLabelFields warehouseId="w" clientId="c" value={EMPTY_LABEL} onChange={onChange} />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: /Return carrier/ }));
    const options = await screen.findAllByRole('option');
    const sandbox = options.find((o) => o.textContent?.includes('BG-TEST Sandbox Carrier'));
    const real = options.find((o) => o.textContent?.includes('Main UPS'));
    expect(sandbox && within(sandbox).queryByText('Test label')).toBeTruthy();
    expect(real && within(real).queryByText('Test label')).toBeNull();
    await user.keyboard('{Escape}');

    rerender(
      <ReturnLabelFields
        warehouseId="w"
        clientId="c"
        value={{ ...EMPTY_LABEL, carrierKey: 'sbx|UPS', carrierServiceId: 'g' }}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole('combobox', { name: /Return carrier/ });
    expect(within(trigger).getByText('Test label')).toBeTruthy();
  });

  it('keeps a real account untagged once chosen', () => {
    render(
      <ReturnLabelFields
        warehouseId="w"
        clientId="c"
        value={{ ...EMPTY_LABEL, carrierKey: 'ups|UPS', carrierServiceId: 'g2' }}
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole('combobox', { name: /Return carrier/ });
    expect(trigger.textContent).toContain('Main UPS');
    expect(within(trigger).queryByText('Test label')).toBeNull();
  });
});
