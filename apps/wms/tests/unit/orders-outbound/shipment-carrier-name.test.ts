/**
 * F-61: a KitStak Sandbox label showed as "UPS · UPS Ground" on the order's Shipments tab and its
 * Packages & tracking card, so it looked like a real UPS shipment. The order now names the carrier
 * account the label was bought on and says when that account is the sandbox.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { Scope } from '@/server/auth/scope';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel } from '@/server/domain/shipping';
import { getOrderDetail } from '@/server/repositories/orders';
import { shipmentCarrierText } from '@/lib/carrier-label';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

describe('shipmentCarrierText', () => {
  it('names the carrier account, then the service', () => {
    expect(
      shipmentCarrierText({
        carrierCode: 'UPS',
        carrierName: 'BG-TEST Sandbox Carrier',
        serviceName: 'UPS Ground',
      }),
    ).toBe('BG-TEST Sandbox Carrier · UPS Ground');
  });

  it('falls back to the carrier code when the account is gone', () => {
    expect(shipmentCarrierText({ carrierCode: 'fedex', carrierName: null, serviceName: 'Ground' })).toBe(
      'FedEx · Ground',
    );
    expect(shipmentCarrierText({ carrierCode: 'UPS', carrierName: '  ', serviceName: 'Ground' })).toBe(
      'UPS · Ground',
    );
  });
});

describe('order detail shipments (F-61)', () => {
  let w: World;
  beforeEach(async () => {
    w = await createWorld();
  }, 60_000);
  afterEach(() => w.close());

  it('carry the carrier account name and mark sandbox labels', async () => {
    await w.db
      .update(schema.carrierConnections)
      .set({ setupName: 'BG-TEST Sandbox Carrier' })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 1,
    });
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    await createLabel(
      w.db,
      w.ctx,
      {
        orderId: o.id,
        carrierConnectionId: w.carrierConnectionId,
        carrierServiceId: w.serviceIds.ground,
        packages: [{ weightOz: 20, length: 10, width: 8, height: 4 }],
      },
      { files: w.files },
    );
    const scope: Scope = { warehouseIds: [w.warehouseId], clientIds: 'all' };
    const detail = await getOrderDetail(w.db, { scope }, o.id);
    const s = detail?.shipments[0];
    expect(s).toMatchObject({ carrierName: 'BG-TEST Sandbox Carrier', isSandbox: true });
    expect(s && shipmentCarrierText(s)).toMatch(/^BG-TEST Sandbox Carrier · /);
  });
});
