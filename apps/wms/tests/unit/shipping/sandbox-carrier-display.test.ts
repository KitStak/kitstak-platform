/**
 * F-61 follow-up: Carrier shipment details and the packing station rate quotes name the sandbox
 * carrier account and mark its labels and rates as tests, like the order panels do.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel } from '@/server/domain/shipping';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { getShipment, listShipments } from '@/server/repositories/shipping';
import { carrierOptions } from '@/server/repositories/returns-carriers';
import { quoteCarrier } from '@/components/packing/pack-types';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

describe('quoteCarrier', () => {
  const carriers = [
    {
      key: 'sbx|UPS',
      connectionId: 'sbx',
      connectionName: 'BG-TEST Sandbox Carrier',
      carrierCode: 'UPS',
      isSandbox: true,
      services: [],
    },
    {
      key: 'ups|UPS',
      connectionId: 'ups',
      connectionName: 'Main UPS',
      carrierCode: 'UPS',
      isSandbox: false,
      services: [],
    },
  ];

  it('names the carrier account and marks sandbox quotes', () => {
    expect(
      quoteCarrier({ carrierConnectionId: 'sbx', carrierCode: 'UPS', serviceName: 'UPS Ground' }, carriers),
    ).toEqual({ text: 'BG-TEST Sandbox Carrier · UPS Ground', isSandbox: true });
    expect(
      quoteCarrier({ carrierConnectionId: 'ups', carrierCode: 'UPS', serviceName: 'UPS Ground' }, carriers),
    ).toEqual({ text: 'Main UPS · UPS Ground', isSandbox: false });
  });

  it('falls back to the carrier code for an unknown account', () => {
    expect(
      quoteCarrier(
        { carrierConnectionId: 'gone', carrierCode: 'USPS', serviceName: 'Priority Mail' },
        carriers,
      ),
    ).toEqual({ text: 'USPS · Priority Mail', isSandbox: false });
  });
});

describe('sandbox labels and carriers on the server', () => {
  let w: World;
  let auth: AuthContext;
  beforeEach(async () => {
    w = await createWorld();
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    await w.db
      .update(schema.carrierConnections)
      .set({ setupName: 'BG-TEST Sandbox Carrier' })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
  }, 60_000);
  afterEach(() => w.close());

  it('Carrier shipment details names the sandbox account and marks the label', async () => {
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
    const row = (await listShipments(w.db, auth, EMPTY_GRID_QUERY)).rows[0];
    expect(row).toMatchObject({ carrier: 'BG-TEST Sandbox Carrier', isSandbox: true });
    expect(await getShipment(w.db, auth, row?.id ?? '')).toMatchObject({
      carrier: 'BG-TEST Sandbox Carrier',
      isSandbox: true,
    });
  });

  it('packing carrier options say which account is the sandbox', async () => {
    const options = await carrierOptions(w.db, w.warehouseId);
    expect(options.length).toBeGreaterThan(0);
    for (const c of options)
      expect(c).toMatchObject({ connectionName: 'BG-TEST Sandbox Carrier', isSandbox: true });
  });
});
