// @vitest-environment jsdom
/**
 * F-51: the Shipping methods tab of the store connection drawer maps a store shipping method to
 * a KitStak carrier service, shows the carrier with each service and puts Save errors on the row.
 */
import '../foundation-f4b/dom-shims';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/lib/query-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/query-client')>()),
  useApiQuery: () => ({
    data: {
      data: [
        { id: 'svc-exp', label: 'Next Day Air', sublabel: '01', meta: { carrierCode: 'UPS' } },
        { id: 'svc-std', label: 'Ground', sublabel: '03', meta: { carrierCode: 'UPS' } },
      ],
    },
    isPending: false,
    isError: false,
  }),
}));

import { ShippingMethodsPanel } from '@/components/integrations/channels/shipping-methods-panel';
import { QueryProvider } from '@/lib/query-client';

describe('F-51: Shipping methods tab', () => {
  it('adds, edits and removes a mapping and shows row errors', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <QueryProvider>
        <ShippingMethodsPanel clientId="client-1" value={[]} onChange={onChange} errors={{}} />
      </QueryProvider>,
    );
    expect(screen.getByText('No shipping methods mapped yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add shipping method' }));
    expect(onChange).toHaveBeenLastCalledWith([{ storeMethod: '', carrierServiceId: '' }]);

    rerender(
      <QueryProvider>
        <ShippingMethodsPanel
          clientId="client-1"
          value={[{ storeMethod: 'Express', carrierServiceId: 'svc-exp' }]}
          onChange={onChange}
          errors={{
            'settings.orders.shippingMethods.0.storeMethod': 'This shipping method is already mapped',
          }}
        />
      </QueryProvider>,
    );
    expect(screen.getByText('UPS · Next Day Air')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('This shipping method is already mapped');
    fireEvent.change(screen.getByLabelText('Store shipping method 1'), {
      target: { value: 'Express 2-day' },
    });
    expect(onChange).toHaveBeenLastCalledWith([
      { storeMethod: 'Express 2-day', carrierServiceId: 'svc-exp' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove shipping method 1' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
