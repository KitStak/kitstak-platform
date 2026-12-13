/**
 * F-25: receiving had no case weight (receive drawer, PO lines, receipts), so the under/over 40 lb
 * receiving fee split was only visible on the bill. The PO lines now carry the pack's weight, the
 * receive drawer shows it (editable) with the rate card band, and the receipt keeps it. A weight typed
 * for a pack with none is saved to the pack type, and for a one-unit pack to the product weight the
 * receiving fee reads.
 */
import { collect, loadEngineFees, localDayIn } from '@/server/repositories/billing-engine';
import { chargeIfFieldsFor, lbToOz } from '@/lib/grid-defs/organization/billing';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { createPurchaseOrder } from '@/server/repositories/purchase-orders-commands';
import { getPurchaseOrder } from '@/server/repositories/purchase-orders';
import { receivePurchaseOrder } from '@/server/repositories/purchase-orders-receive';
import { createVendor } from '@/server/repositories/vendors';
import { poCreateSchema, receiveBodySchema } from '@/lib/grid-defs/receiving/po-schemas';
import { vendorFormSchema } from '@/lib/grid-defs/receiving/vendors';
import { receivingFeeBandText, toPounds, weightBand } from '@/lib/grid-defs/receiving/case-weight';
import { createWorld, type World } from '../foundation/domain/fixtures';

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
  const pt = (productId: string, packType: string, uomQty: number, weight: number, weightUnit = 'Pound') => ({
    productId,
    packType,
    kind: (uomQty === 1 ? 'Primary' : 'Hierarchical') as 'Primary' | 'Hierarchical',
    uomQty,
    weight,
    weightUnit,
  });
  // Widget: a 12-unit case that weighs 48 lb. Gadget: no weights at all yet.
  await w.db
    .insert(schema.productPackTypes)
    .values([
      pt(w.productId, 'Each', 1, 8, 'Ounce'),
      pt(w.productId, 'Case', 12, 48),
      pt(w.product2Id, 'Each', 1, 0),
      pt(w.product2Id, 'Case', 12, 0),
    ]);
  await w.db.update(schema.products).set({ weightOz: 0 }).where(eq(schema.products.id, w.product2Id));
});
afterEach(() => w.close());

async function po(lines: { productId: string; packType: string; qty: number }[]) {
  const address = {
    name: 'Dock',
    line1: '1 Supply Way',
    line2: '',
    postalCode: '38118',
    city: 'Memphis',
    phone: '',
    country: 'US',
    state: 'TN',
  };
  const v = await createVendor(
    w.db,
    w.ctx,
    auth.scope,
    vendorFormSchema.parse({
      clientId: w.clientId,
      displayName: 'V F25',
      vendorName: 'V LLC',
      useShipAsBilling: true,
      shipping: address,
    }),
  );
  return await createPurchaseOrder(
    w.db,
    w.ctx,
    auth.scope,
    poCreateSchema.parse({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      code: 'PO-F25',
      poType: 'Purchase Order',
      poDate: '2026-12-08T15:00:00.000Z',
      vendorId: v.id,
      lines: lines.map((l) => ({
        productId: l.productId,
        packType: l.packType,
        orderedQuantity: l.qty,
        unitCost: 1,
      })),
    }),
  );
}

describe('F-25 case weight at receive', () => {
  it('works out the band from the rate card breaks', () => {
    expect(toPounds(8, 'Ounce')).toBe(0.5);
    expect(toPounds(0, 'Pound')).toBeNull();
    expect(weightBand(45, [40])).toBe('Over 40 lb');
    expect(weightBand(40, [40])).toBe('40 lb or under');
    expect(weightBand(55, [70, 40])).toBe('Over 40 lb up to 70 lb');
    expect(weightBand(45, [])).toBeNull();
    expect(weightBand(null, [40])).toBe('No weight');
    expect(
      receivingFeeBandText({ caseWeightLb: 45, productWeightLb: null, uomQuantity: 1, breaksLb: [40] }),
    ).toBe('Receiving fee band: Over 40 lb');
    expect(
      receivingFeeBandText({ caseWeightLb: 48, productWeightLb: 4, uomQuantity: 12, breaksLb: [40] }),
    ).toBe('Receiving fee band: 40 lb or under, by the product weight of 4 lb');
    expect(
      receivingFeeBandText({ caseWeightLb: 48, productWeightLb: 4, uomQuantity: 12, breaksLb: [] }),
    ).toBeNull();
  });

  it('shows the pack weight on PO lines and the rate card breaks on the PO', async () => {
    const contract = (
      await w.db
        .insert(schema.billingContracts)
        .values({
          name: 'Rates',
          clientId: w.clientId,
          warehouseId: w.warehouseId,
          calcStartDate: '2026-12-01',
          frequency: 'Monthly',
        })
        .returning()
    )[0]!;
    await w.db.insert(schema.billingFees).values({
      contractId: contract.id,
      name: 'Receiving over 40 lb',
      operationType: 'Receiving',
      feeBy: 'Product',
      chargeBy: 'Product (Pack Quantity)',
      conditions: [{ field: 'productWeight', comparator: 'Greater Than', value: 640 }] as never,
    });
    await w.db.insert(schema.billingFees).values({
      contractId: contract.id,
      name: 'Heavy case',
      operationType: 'Receiving',
      feeBy: 'Per Receiving Line',
      chargeBy: 'Receiving Line',
      conditions: [{ field: 'caseWeight', comparator: 'gt', value: lbToOz(40) }] as never,
    });
    const created = await po([{ productId: w.productId, packType: 'Case', qty: 2 }]);
    const detail = await getPurchaseOrder(w.db, auth.scope, created.id);
    expect(detail.lines[0]).toMatchObject({ caseWeightLb: 48, productWeightLb: 0.5 });
    expect(detail.receivingWeightBreaksLb).toEqual([40]);
    expect(detail.caseWeightBreaksLb).toEqual([40]);
    expect(chargeIfFieldsFor('Receiving').some((f) => f.key === 'caseWeight')).toBe(true);
    expect(chargeIfFieldsFor('Shipment').some((f) => f.key === 'caseWeight')).toBe(false);
    await receivePurchaseOrder(
      w.db,
      w.ctx,
      auth.scope,
      created.id,
      receiveBodySchema.parse({
        lines: [{ lineId: created.lines[0]!.id, quantity: 2, locationId: w.loc.receiving, caseWeightLb: 41 }],
      }),
    );
    const fees = await loadEngineFees(w.db, contract.id);
    const fee = fees.find((f) => f.name === 'Heavy case')!;
    const scope = {
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      from: '2000-01-01',
      to: '2100-01-01',
      startDay: '2000-01-01',
      localDay: localDayIn('UTC'),
    };
    expect(await collect(w.db, scope, fee, 'Rates')).toHaveLength(1);
    await w.db
      .update(schema.receipts)
      .set({ caseWeightLb: 40 })
      .where(eq(schema.receipts.purchaseOrderId, created.id));
    expect(await collect(w.db, scope, fee, 'Rates')).toHaveLength(0);
    await w.db
      .update(schema.receipts)
      .set({ caseWeightLb: null })
      .where(eq(schema.receipts.purchaseOrderId, created.id));
    expect(await collect(w.db, scope, fee, 'Rates')).toHaveLength(0);
    const light = { ...fee, conditions: [{ field: 'caseWeight', comparator: 'lt', value: lbToOz(40) }] };
    expect(await collect(w.db, scope, light, 'Rates')).toHaveLength(0);
  });

  it('keeps the case weight on the receipt, and saves a typed weight where the product has none', async () => {
    const created = await po([
      { productId: w.productId, packType: 'Case', qty: 2 },
      { productId: w.product2Id, packType: 'Case', qty: 1 },
      { productId: w.product2Id, packType: 'Each', qty: 3 },
    ]);
    const [widgetCase, gadgetCase, gadgetEach] = created.lines;
    const result = await receivePurchaseOrder(
      w.db,
      w.ctx,
      auth.scope,
      created.id,
      receiveBodySchema.parse({
        lines: [
          { lineId: widgetCase?.id ?? '', quantity: 2, locationId: w.loc.receiving },
          { lineId: gadgetCase?.id ?? '', quantity: 1, locationId: w.loc.receiving, caseWeightLb: 45 },
          { lineId: gadgetEach?.id ?? '', quantity: 3, locationId: w.loc.receiving, caseWeightLb: 1.5 },
        ],
      }),
    );
    const receipts = await w.db.select().from(schema.receipts);
    const weightOf = (id: string) => receipts.find((r) => r.id === id)?.caseWeightLb;
    expect(result.receiptIds.map(weightOf)).toEqual([48, 45, 1.5]);

    const packs = await w.db
      .select()
      .from(schema.productPackTypes)
      .where(eq(schema.productPackTypes.productId, w.product2Id));
    expect(packs.find((p) => p.packType === 'Case')?.weight).toBe(45);
    expect(packs.find((p) => p.packType === 'Each')?.weight).toBe(1.5);
    // The one-unit pack fills the product weight the receiving fee's Product Weight reads (ounces).
    const gadget = (await w.db.select().from(schema.products).where(eq(schema.products.id, w.product2Id)))[0];
    expect(gadget?.weightOz).toBe(24);
    // An existing pack weight is never overwritten from the receive drawer.
    const widgetCasePack = (
      await w.db
        .select()
        .from(schema.productPackTypes)
        .where(eq(schema.productPackTypes.productId, w.productId))
    ).find((p) => p.packType === 'Case');
    expect(widgetCasePack?.weight).toBe(48);
  });

  it('rejects a case weight of 0 or less', () => {
    expect(() =>
      receiveBodySchema.parse({ lines: [{ lineId: 'x', quantity: 1, locationId: 'y', caseWeightLb: 0 }] }),
    ).toThrow(/more than 0/);
  });
});
