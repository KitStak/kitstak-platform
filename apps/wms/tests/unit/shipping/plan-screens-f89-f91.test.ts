/**
 * Fix list F-89 to F-91 (WMS, shipment plan screens).
 *
 * F-89: the plan lifecycle stepper read "Skipped" for a stage the plan moved past without using it. Those
 * stages are optional, so they read "Optional", as optional wizard steps do.
 * F-90: Expected load read "0.00 lb" when the products had no weight. It now reads "Unknown", or
 * "At least" with how many products have no weight.
 * F-91: the Create label dialog didn't say that the plan's warehouse has no carrier set up. Its orders now
 * carry that reason and the dialog names the warehouse and links to carrier setup.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { expectedLoad, lifecycleSteps } from '@/components/shipment-plans/plan-form-model';
import { CARRIER_SETUP_HREF, noCarrierNotice } from '@/components/shipping/create-label-dialog';
import { createOrder } from '@/server/domain/orders';
import {
  labelBlockReason,
  labelCandidates,
  NO_CARRIER_REASON,
} from '@/server/repositories/shipping-label-candidates';
import { sumOrderLines } from '@/server/repositories/shipment-plans-lists';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

describe('F-89: lifecycle stages the plan moved past read Optional', () => {
  it('marks unused stages optional, never skipped', () => {
    const steps = lifecycleSteps('Shipped', new Set(['Open', 'Shipped']), {});
    expect(steps.map((s) => s.state)).toEqual(['done', 'optional', 'optional', 'optional', 'done']);
    expect(steps.some((s) => (s.state as string) === 'skipped')).toBe(false);
  });
  it('keeps stamped and reached stages done', () => {
    const steps = lifecycleSteps('Loading Completed', new Set(['Open', 'Loading Started']), {
      'Loading Completed': '2026-11-01T12:00:00.000Z',
    });
    expect(steps.map((s) => s.state)).toEqual(['done', 'optional', 'done', 'current', 'upcoming']);
  });
});

describe('F-90: expected load never shows a misleading 0 lb', () => {
  const none = {
    storedWeightLb: 0,
    storedVolumeFt3: 0,
    lineWeightLb: 0,
    lineVolumeFt3: 0,
    missingDimsProducts: 2,
    missingWeightProducts: 2,
    missingVolumeProducts: 2,
    unitCount: 5,
  };
  it('reads Unknown when no product on the plan has a weight', () => {
    const r = expectedLoad(none);
    expect(r.weightLb).toBeNull();
    expect(r.weightText).toBe('Unknown');
    expect(r.volumeText).toBe('volume unknown');
    expect(r.warning).toBe('2 products have no weight');
  });
  it('reads At least when some products have no weight', () => {
    const r = expectedLoad({
      ...none,
      lineWeightLb: 3.5,
      lineVolumeFt3: 1.2,
      missingDimsProducts: 2,
      missingWeightProducts: 1,
      missingVolumeProducts: 0,
    });
    expect(r.weightLb).toBe(3.5);
    expect(r.weightText).toBe('At least 3.50 lb');
    expect(r.volumeText).toBe('1.20 ft³');
    expect(r.warning).toBe('1 product has no weight · 1 more is missing dimensions');
  });
  it('reads the plain total when every product has a weight', () => {
    const r = expectedLoad({
      ...none,
      lineWeightLb: 3.5,
      lineVolumeFt3: 1.2,
      missingDimsProducts: 0,
      missingWeightProducts: 0,
      missingVolumeProducts: 0,
    });
    expect(r).toMatchObject({ weightText: '3.50 lb', volumeText: '1.20 ft³', warning: null });
  });
  it('keeps 0.00 lb for a plan with no orders', () => {
    const r = expectedLoad({ ...none, missingDimsProducts: 0, missingWeightProducts: 0, unitCount: 0 });
    expect(r).toMatchObject({ weightText: '0.00 lb', warning: null });
  });
  it('shows the weight entered on the plan when the lines have none', () => {
    const r = expectedLoad({ ...none, storedWeightLb: 2.8 });
    expect(r.weightText).toBe('2.80 lb');
    expect(r.volumeText).toBe('volume unknown');
    expect(r.sourceLabel).toBe('entered on plan (order lines have no weight)');
  });
});

describe('F-91: the label dialog says when a warehouse has no carrier', () => {
  it('blocks an order whose warehouse has no carrier, after the other reasons', () => {
    expect(labelBlockReason('Ready to Ship', 0, false, false)).toBe(NO_CARRIER_REASON);
    expect(labelBlockReason('Ready to Ship', 0, true, false)).toMatch(/pickup/i);
    expect(labelBlockReason('Shipped', 0, false, false)).toContain('Shipped order');
    expect(labelBlockReason('Ready to Ship', 0, false, true)).toBeNull();
  });
  it('names the warehouses with no carrier and links to carrier setup', () => {
    expect(noCarrierNotice([{ warehouseCode: 'MLT1', noCarrier: false }])).toBeNull();
    expect(
      noCarrierNotice([
        { warehouseCode: 'MLT1', noCarrier: true },
        { warehouseCode: 'MLT1', noCarrier: true },
      ]),
    ).toBe(
      "Warehouse MLT1 has no active carrier connection, so its orders can't get a label. Set up a carrier for it, then create the labels here.",
    );
    expect(
      noCarrierNotice([
        { warehouseCode: 'B2', noCarrier: true },
        { warehouseCode: 'A1', noCarrier: true },
      ]),
    ).toContain('Warehouses A1 and B2 have no active carrier connection');
    expect(CARRIER_SETUP_HREF).toBe('/integrations/carriers');
  });
});

describe('F-90 and F-91 on the database', () => {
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
  }, 60_000);
  afterEach(() => w.close());

  it('counts products with no weight and no dimensions on the order lines', async () => {
    await w.db
      .update(schema.products)
      .set({ weightOz: 0, lengthIn: 0 })
      .where(eq(schema.products.id, w.product2Id));
    const o = await createOrder(
      w.db,
      w.ctx,
      orderInput(w, [
        { productId: w.productId, quantity: 2 },
        { productId: w.product2Id, quantity: 3 },
      ]),
    );
    const t = await sumOrderLines(w.db, auth.scope, [o.id]);
    expect(t).toMatchObject({
      weightLb: 1,
      missingDimsProducts: 1,
      missingWeightProducts: 1,
      missingVolumeProducts: 1,
    });
  });

  it('leaves a fully cancelled line out of the missing weight and dimensions counts', async () => {
    // Product 1 has no weight on an open line; product 2 has no dimensions, but only on a cancelled line.
    await w.db.update(schema.products).set({ weightOz: 0 }).where(eq(schema.products.id, w.productId));
    await w.db.update(schema.products).set({ lengthIn: 0 }).where(eq(schema.products.id, w.product2Id));
    const o = await createOrder(
      w.db,
      w.ctx,
      orderInput(w, [
        { productId: w.productId, quantity: 2 },
        { productId: w.product2Id, quantity: 3 },
      ]),
    );
    await w.db
      .update(schema.orderLines)
      .set({ cancelledQuantity: 3 })
      .where(and(eq(schema.orderLines.orderId, o.id), eq(schema.orderLines.productId, w.product2Id)));
    const t = await sumOrderLines(w.db, auth.scope, [o.id]);
    expect(t).toMatchObject({
      units: 2,
      missingDimsProducts: 1,
      missingWeightProducts: 1,
      missingVolumeProducts: 0,
    });
    const load = expectedLoad({
      storedWeightLb: 0,
      storedVolumeFt3: 0,
      lineWeightLb: t.weightLb,
      lineVolumeFt3: t.volumeFt3,
      missingDimsProducts: t.missingDimsProducts,
      missingWeightProducts: t.missingWeightProducts,
      missingVolumeProducts: t.missingVolumeProducts,
      unitCount: t.units,
    });
    expect(load.warning).toBe('1 product has no weight');
  });

  it('flags orders in a warehouse with no active carrier connection', async () => {
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    const before = (await labelCandidates(w.db, auth, {})).find((r) => r.id === o.id);
    expect(before).toMatchObject({ noCarrier: false, blockedReason: null });

    await w.db
      .update(schema.carrierConnections)
      .set({ isActive: false })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    const after = (await labelCandidates(w.db, auth, {})).find((r) => r.id === o.id);
    expect(after).toMatchObject({ noCarrier: true, blockedReason: NO_CARRIER_REASON });
  });

  it('leaves an order blocked for another reason out of the no-carrier notice', async () => {
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    await w.db.insert(schema.shipments).values({
      orderId: o.id,
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      carrierConnectionId: w.carrierConnectionId,
      trackingNumber: '1ZACTIVE001',
      weight: 8,
      length: 4,
      width: 4,
      height: 2,
      carrierCode: 'UPS',
      serviceName: 'Ground',
      labelType: 'Shipping Label',
      labelStatus: 'Active',
    } as never);
    await w.db
      .update(schema.carrierConnections)
      .set({ isActive: false })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    const rows = await labelCandidates(w.db, auth, {});
    const row = rows.find((r) => r.id === o.id);
    expect(row?.blockedReason).toMatch(/active label/);
    expect(row?.noCarrier).toBe(false);
    expect(noCarrierNotice(rows.filter((r) => r.id === o.id))).toBeNull();
  });
});
