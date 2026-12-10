/** An order's carrier comes from its carrier service: one connection can offer UPS and USPS services. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { carrierLookup } from '@/components/orders/wizard/order-save';
import type { OrderFormOptions } from '@/components/orders/orders-client';
import {
  createOrder,
  createOrderBodySchema,
  updateOrder,
  updateOrderBodySchema,
} from '@/server/repositories/orders-commands';
import { createWorld, orderInput, type World } from './fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

describe('order carrier', () => {
  it('saves USPS for a USPS service on a connection whose first service is UPS', async () => {
    const order = await createOrder(
      w.db,
      w.ctx,
      createOrderBodySchema.parse(
        orderInput(w, [{ productId: w.productId, quantity: 1 }], {
          // What the wizard sent before the fix: the connection's (first service's) carrier.
          carrier: 'UPS',
          carrierConnectionId: w.carrierConnectionId,
          carrierServiceId: w.serviceIds.priority,
        }),
      ),
    );
    expect(order.carrier).toBe('USPS');

    const updated = await updateOrder(
      w.db,
      w.ctx,
      order.id,
      updateOrderBodySchema.parse({
        version: order.version,
        patch: { carrierServiceId: w.serviceIds.nextDay },
      }),
    );
    expect(updated.carrier).toBe('UPS');
  });

  it('the wizard names the carrier of the chosen service', () => {
    const options = {
      carriers: [
        {
          connectionId: 'c1',
          label: 'Sandbox',
          carrierCode: 'UPS',
          services: [
            { id: 's1', name: 'Ground', carrierCode: 'UPS', transitDays: 5, isInternational: false },
            {
              id: 's2',
              name: 'Ground Advantage',
              carrierCode: 'USPS',
              transitDays: 5,
              isInternational: false,
            },
          ],
        },
      ],
    } as unknown as OrderFormOptions;
    const lookup = carrierLookup(options);
    expect(lookup.carrierCode('c1', 's2')).toBe('USPS');
    expect(lookup.serviceName('s2')).toBe('Ground Advantage');
    expect(lookup.carrierCode('c1', null)).toBe('UPS');
  });
});
