import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shipmentOrders, orderLines } from '@/server/db/schema';
import { sandboxCarrier } from '@/server/domain/carriers';
import { createLabel } from '@/server/domain/shipping';
import { createOrder, updateOrder } from '@/server/domain/orders';
import { migrateTenantSchema } from '@/server/tenancy/migrations';
import { createWorld, orderInput, type World } from './fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());
const undo = readFileSync('scripts/0025_deal_order_cents_reverse.sql', 'utf8');
const input = (unitPrice: number) => ({
  ...orderInput(w, []),
  totalShippingCost: 10.01,
  shippingPaid: 2.45,
  taxAmount: 0.29,
  discount: 0.01,
  lines: [{ productId: w.productId, quantity: 3, unitPrice }],
});
const lines = (id: string) => w.db.select().from(orderLines).where(eq(orderLines.orderId, id));
const deal = { dealHandoff: true };

describe('T-11 deal handoff cents', () => {
  it('stores integer prices through creation, line replacement, additions and legacy edits', async () => {
    const order = await createOrder(w.db, w.ctx, input(0.29), deal);
    expect(order).toMatchObject({
      salesPrice: 0.87,
      salesPriceCents: 87,
      totalShippingCostCents: 1001,
      shippingPaidCents: 245,
      taxAmountCents: 29,
      discountCents: 1,
      rateCents: 0,
      returnShippingCostCents: null,
    });
    const [first] = await lines(order.id);
    expect(first.unitPriceCents).toBe(29);
    const updated = await updateOrder(w.db, w.ctx, {
      id: order.id,
      version: order.version,
      patch: { totalShippingCost: 18.21, returnShippingCost: 0.01 },
      lines: [
        { id: first.id, productId: w.productId, quantity: 2, unitPrice: 0.07 },
        { productId: w.product2Id, quantity: 3, unitPrice: 1.11 },
      ],
    });
    expect(updated).toMatchObject({
      salesPriceCents: 347,
      totalShippingCostCents: 1821,
      returnShippingCostCents: 1,
    });
    expect((await lines(order.id)).map((l) => l.unitPriceCents)).toEqual(expect.arrayContaining([7, 111]));
    const [oldWriter] = await w.db
      .update(shipmentOrders)
      .set({ rate: 13.15, discount: 0.19, returnShippingCost: null })
      .where(eq(shipmentOrders.id, order.id))
      .returning();
    expect(oldWriter).toMatchObject({ rateCents: 1315, discountCents: 19, returnShippingCostCents: null });
    await expect(w.db.update(shipmentOrders).set({ salesPriceCents: null })).rejects.toThrow();
    await expect(w.db.update(orderLines).set({ unitPrice: 1.005 })).rejects.toThrow();
    await expect(w.t.pg.exec(undo)).rejects.toThrow(/Handoff prices exist/);
    await w.t.pg.exec('ROLLBACK');
    expect((await lines(order.id)).map((l) => l.unitPriceCents)).toEqual(expect.arrayContaining([7, 111]));
  });
  it('rejects fractional cents and overflow before saving the order or editing its lines', async () => {
    for (const price of [1.005, 2 ** 44])
      await expect(createOrder(w.db, w.ctx, input(price), deal)).rejects.toThrow(/whole cents/);
    await expect(createOrder(w.db, w.ctx, { ...input(1), discount: 0.023 }, deal)).rejects.toThrow(
      /whole cents/,
    );
    expect(await w.db.select().from(shipmentOrders)).toHaveLength(0);
    const order = await createOrder(w.db, w.ctx, input(1), deal);
    await expect(
      updateOrder(w.db, w.ctx, { id: order.id, version: order.version, lines: input(0.001).lines }),
    ).rejects.toThrow(/whole cents/);
    expect((await lines(order.id))[0].unitPriceCents).toEqual(100);
  });
  it('stores an issued sandbox label even when the carrier sums include floating-point dust', async () => {
    const order = await createOrder(w.db, w.ctx, input(0.29), deal);
    const issue = sandboxCarrier.createLabel.bind(sandboxCarrier);
    const adapter = vi.spyOn(sandboxCarrier, 'createLabel').mockImplementationOnce(async (request) => {
      const label = await issue(request);
      return {
        ...label,
        totalAmount: 0.1 + 0.2,
        packages: label.packages.map((pkg, i) => ({ ...pkg, amount: i ? 0.2 : 0.1 })),
      };
    });
    try {
      const pkg = { weightOz: 20, length: 10, width: 8, height: 4 };
      const label = await createLabel(
        w.db,
        w.ctx,
        {
          orderId: order.id,
          carrierConnectionId: w.carrierConnectionId,
          carrierServiceId: w.serviceIds.ground,
          packages: [pkg, pkg],
          format: 'ZPL',
        },
        { files: w.files },
      );
      expect(adapter).toHaveBeenCalledOnce();
      expect(label.totalAmount).toBe(0.3);
      expect(label.shipments).toHaveLength(2);
      const [stored] = await w.db.select().from(shipmentOrders).where(eq(shipmentOrders.id, order.id));
      expect(stored).toMatchObject({ rateCents: 30, totalShippingCostCents: 30 });
    } finally {
      adapter.mockRestore();
    }
  });

  it('reverses and replays migration 0025 without rounding historical sub-cent amounts', async () => {
    const order = await createOrder(w.db, w.ctx, input(0.1234));
    expect(order.salesPriceCents).toBeNull();
    await w.t.pg.exec(undo);
    await w.t.pg.exec(undo);
    expect((await migrateTenantSchema(w.db, 'wms')).applied).toEqual(['0025_deal_order_cents']);
    expect((await migrateTenantSchema(w.db, 'wms')).applied).toEqual([]);
    expect((await lines(order.id))[0]).toMatchObject({ unitPrice: 0.1234, unitPriceCents: null });
    expect(await createOrder(w.db, w.ctx, input(0.01), deal)).toMatchObject({ salesPriceCents: 3 });
  });
});
