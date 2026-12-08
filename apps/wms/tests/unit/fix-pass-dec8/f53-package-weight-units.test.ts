/**
 * F-53: shipment rows store the package weight in ounces (labels write ounces; weight_unit
 * defaults to Ounce), but the order's Shipments tab printed that number as pounds, so a 9.92 oz
 * item showed a 9.92 lb package. The order detail now hands the UI the package weight in ounces,
 * converting any row stored in pounds, and the tab formats it like every other order weight.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { createOrder } from '@/server/domain/orders/create-update';
import { getOrderDetail, shipmentWeightOz } from '@/server/repositories/orders';
import { formatOrderWeight } from '@/components/orders/orders-columns';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

async function shipment(orderId: string, weight: number, weightUnit?: string) {
  await w.db.insert(schema.shipments).values({
    orderId,
    clientId: w.clientId,
    warehouseId: w.warehouseId,
    carrierConnectionId: w.carrierConnectionId,
    carrierServiceId: w.serviceIds.ground,
    trackingNumber: `1ZKS${Math.round(weight * 1000)}${weightUnit ?? ''}`,
    weight,
    ...(weightUnit ? { weightUnit } : {}),
    length: 10,
    width: 8,
    height: 4,
    carrierCode: 'UPS',
    serviceName: 'Ground',
    labelType: 'Shipping Label',
    labelStatus: 'Active',
  } as never);
}

describe('F-53: package weight keeps its unit', () => {
  it('reports a label weight stored in ounces as ounces, and converts a pound row', async () => {
    const order = await createOrder(
      w.db,
      w.ctx,
      orderInput(w, [{ productId: w.productId, quantity: 1 }], { skipAddressVerification: true }),
    );
    await shipment(order.id, 9.92);
    await shipment(order.id, 2, 'Pound');
    const detail = await getOrderDetail(
      w.db,
      { scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } },
      order.code,
    );
    const weights = (detail?.shipments ?? []).map((s) => s.weightOz).sort((a, b) => a - b);
    expect(weights).toEqual([9.92, 32]);
    expect(formatOrderWeight(9.92)).toBe('9.92 oz');
    expect(formatOrderWeight(32)).toBe('2.00 lb');
  });

  it('converts units explicitly', () => {
    expect(shipmentWeightOz(9.92, 'Ounce')).toBe(9.92);
    expect(shipmentWeightOz(9.92, null)).toBe(9.92);
    expect(shipmentWeightOz(1.5, 'Pound')).toBe(24);
  });
});
