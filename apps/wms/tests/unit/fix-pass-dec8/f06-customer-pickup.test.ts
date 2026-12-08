/**
 * Fix list F-06 (P0, WMS, Money): customer pickup (will call) and automatic return extra-item fees.
 *
 * The two Glow Co. pickups were marked by a note, got carrier labels, landed on the End of Day
 * carrier manifest and billed as $3 ecommerce orders instead of $1.75 pickups. Customer pickup and
 * return additional item only billed when someone logged a VAS operation by hand, and restocking a
 * second unit of a return created no $0.50 charge.
 */
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import {
  additionalUnits,
  autoVasKind,
  feeTakesPickups,
  isCustomerPickup,
  PICKUP_CARRIER,
  PICKUP_SERVICE,
} from '@/lib/customer-pickup';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder, updateOrder } from '@/server/domain/orders';
import { createLabel, shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { verifyDatabase } from '@/server/db/seed/verify';
import { createContract, createFee } from '@/server/repositories/billing';
import { calculateContracts } from '@/server/repositories/billing-reports';
import { insertRma, type ScopedCtx } from '@/server/repositories/returns';
import { receiveRma, receiveRmaSchema } from '@/server/repositories/returns-receive';
import { labelBlockReason } from '@/server/repositories/shipping-label-candidates';
import { dbRun } from '@/server/db/sql';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const PICKUP = { carrier: PICKUP_CARRIER, shippingService: PICKUP_SERVICE };

describe('F-06: what counts as a customer pickup (pure)', () => {
  it('reads the pickup carrier or the will call service, in any case or spelling', () => {
    expect(isCustomerPickup(PICKUP)).toBe(true);
    expect(isCustomerPickup({ carrier: 'Customer Pickup' })).toBe(true);
    expect(isCustomerPickup({ carrier: null, shippingService: 'WILL-CALL' })).toBe(true);
    expect(isCustomerPickup({ carrier: 'UPS', shippingService: 'Ground' })).toBe(false);
    expect(isCustomerPickup({})).toBe(false);
  });

  it('names the VAS types that bill automatically', () => {
    expect(autoVasKind('Customer Pickup')).toBe('customerPickup');
    expect(autoVasKind('Will call pickup')).toBe('customerPickup');
    expect(autoVasKind('Return Additional Item')).toBe('returnAdditionalItem');
    expect(autoVasKind('Returns - additional items')).toBe('returnAdditionalItem');
    expect(autoVasKind('Special Project')).toBeNull();
    expect(autoVasKind(null)).toBeNull();
  });

  it("charges every unit after a return's first", () => {
    expect(additionalUnits(0, 1)).toBe(0);
    expect(additionalUnits(0, 3)).toBe(2);
    expect(additionalUnits(1, 1)).toBe(1);
    expect(additionalUnits(2, 0)).toBe(0);
  });

  it('a Shipment fee takes pickups only when its Charge If asks for them', () => {
    expect(feeTakesPickups([])).toBe(false);
    expect(feeTakesPickups([{ field: 'isGift', value: true }])).toBe(false);
    expect(feeTakesPickups([{ field: 'isCustomerPickup', value: true }])).toBe(true);
    expect(feeTakesPickups([{ field: 'carrier', value: 'Customer Pickup' }])).toBe(true);
    expect(feeTakesPickups([{ field: 'shipmentMethod', value: ['Will call'] }])).toBe(true);
  });

  it('the label dialog explains why a pickup gets no label', () => {
    expect(labelBlockReason('Ready to Ship', 0, true)).toMatch(/pickup/i);
    expect(labelBlockReason('Ready to Ship', 0)).toBeNull();
  });
});

let w: World;
let auth: AuthContext;
let ctx: ScopedCtx;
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
  ctx = { ...w.ctx, scope } as ScopedCtx;
}, 60_000);
afterEach(() => w.close());

/** Allocated, picked and packed (Ready to Ship). */
async function packedOrder(qty: number, extra: Record<string, unknown> = {}): Promise<string> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty,
  });
  const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: qty }], extra));
  await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
  for (const [type, loc] of [
    ['Picking', w.loc.pick],
    ['Packing', w.loc.pack],
  ] as const) {
    const ids = (
      await w.db
        .select()
        .from(schema.tasks)
        .where(and(eq(schema.tasks.jobId, jobId ?? ''), eq(schema.tasks.taskType, type)))
    ).map((t) => t.id);
    if (ids.length) await execute(w.db, w.ctx, { taskIds: ids, targetLocationId: loc });
  }
  return o.id;
}

const orderRow = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0]!;
const pkg = { weightOz: 20, length: 10, width: 8, height: 4 };

describe('F-06: a pickup order ships with no label and stays off the carrier manifest', () => {
  it('allocates, picks, packs and ships (picked up) a pickup order without a label', async () => {
    const id = await packedOrder(2, PICKUP);
    expect((await orderRow(id)).status).toBe('Ready to Ship');
    await expect(
      createLabel(
        w.db,
        w.ctx,
        {
          orderId: id,
          carrierConnectionId: w.carrierConnectionId,
          carrierServiceId: w.serviceIds.ground,
          packages: [pkg],
        },
        { files: w.files },
      ),
    ).rejects.toThrow(/customer pickup and needs no label/);
    // The HTTP surface always asks for a label (requireLabel: true); a pickup still ships.
    const res = await shipOrders(w.db, w.ctx, { orderIds: [id], requireLabel: true });
    expect(res.failed).toEqual([]);
    expect((await orderRow(id)).status).toBe('Shipped');
    expect(await w.db.select().from(schema.shipments).where(eq(schema.shipments.orderId, id))).toEqual([]);
    expect(await w.db.select().from(schema.endOfDayManifests)).toEqual([]);
    const verify = await verifyDatabase(w.db);
    expect(verify.issues.filter((i) => i.check === 'shipped_without_label')).toEqual([]);
  });

  it('still refuses to ship a carrier order with no label', async () => {
    const id = await packedOrder(1);
    const res = await shipOrders(w.db, w.ctx, { orderIds: [id], requireLabel: true });
    expect(res.failed[0]?.message).toMatch(/no active shipping label/);
  });

  it('refuses to turn a labelled order into a pickup until the label is voided', async () => {
    const id = await packedOrder(1);
    await createLabel(
      w.db,
      w.ctx,
      {
        orderId: id,
        carrierConnectionId: w.carrierConnectionId,
        carrierServiceId: w.serviceIds.ground,
        packages: [pkg],
      },
      { files: w.files },
    );
    const o = await orderRow(id);
    await expect(
      updateOrder(w.db, w.ctx, {
        id,
        version: o.version,
        patch: { ...PICKUP, carrierConnectionId: null, carrierServiceId: null },
      }),
    ).rejects.toThrow(/Void the label/);
  });
});

/* ---------------- billing ---------------- */

const NOW = new Date('2026-12-02T18:00:00.000Z');
const NOV = { mode: 'custom' as const, start: '2026-11-01', end: '2026-11-30' };
/** Noon in Chicago on 11/20. */
const AT = '2026-11-20T18:00:00.000Z';

const fee = (
  name: string,
  operationType: string,
  feeBy: string,
  chargeBy: string,
  rate: number,
  extra: Record<string, unknown> = {},
) =>
  feeSchema.parse({
    ...FEE_DEFAULTS,
    name,
    operationType,
    feeBy,
    chargeBy,
    pricingMode: 'perUnit',
    tiers: [{ fromQty: 1, toQty: null, rate }],
    ...extra,
  });

async function vasType(name: string): Promise<string> {
  return (
    await w.db
      .insert(schema.lookupValues)
      .values({ type: 'vas_type', name, meta: { calculationType: 'Vas Quantity' } })
      .returning()
  )[0]!.id;
}

async function contract(fees: ReturnType<typeof fee>[]): Promise<string> {
  const c = await createContract(
    w.db,
    auth,
    { userId: w.userId, source: 'Web' },
    contractSchema.parse({
      name: 'Glow Co. ecommerce',
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      calcStartDate: '2026-11-01',
      frequency: 'Monthly',
    }),
  );
  for (const f of fees) await createFee(w.db, auth, { userId: w.userId, source: 'Web' }, c.id, f);
  return c.id;
}

async function bill(contractId: string) {
  const out = await calculateContracts(
    w.db,
    auth,
    { userId: w.userId, source: 'Web' },
    { ids: [contractId], ...NOV },
    NOW,
  );
  const report = out.reports[0]!;
  expect(report.status).toBe('Successful');
  const lines = await w.db
    .select()
    .from(schema.billingReportLines)
    .where(eq(schema.billingReportLines.reportId, report.reportId));
  const sum = (isDetail: boolean) => {
    const out: Record<string, { quantity: number; total: number; refs: string[] }> = {};
    for (const l of lines.filter((x) => x.isDetail === isDetail)) {
      const e = (out[l.feeName] ??= { quantity: 0, total: 0, refs: [] });
      e.quantity += l.quantity;
      e.total = Math.round((e.total + l.adjustedPrice) * 100) / 100;
      if (l.referenceNumber) e.refs.push(l.referenceNumber);
    }
    return out;
  };
  return { total: report.totalPrice, lines: sum(false), detail: sum(true) };
}

let soSeq = 0;
async function shippedSo(extra: Partial<typeof schema.shipmentOrders.$inferInsert> = {}): Promise<string> {
  soSeq += 1;
  const code = `SO-${String(soSeq).padStart(3, '0')}`;
  await w.db.insert(schema.shipmentOrders).values({
    code,
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    channel: 'Shopify',
    customerName: 'Pat',
    customerEmail: 'pat@x.io',
    shipAddress: '1 Main',
    shipCity: 'Memphis',
    shipState: 'TN',
    shipZip: '38118',
    status: 'Shipped',
    totalQuantity: 1,
    totalWeightOz: 8,
    salesPrice: 10,
    orderDate: '2026-11-19T20:00:00.000Z',
    shippedAt: AT,
    carrier: 'UPS',
    shippingService: 'Ground',
    ...extra,
  });
  return code;
}

describe('F-06: a pickup bills the pickup fee, not the ecommerce order fee', () => {
  it('bills 216 style carrier orders at $3 and pickups at $1.75 with no VAS logged by hand', async () => {
    const pickupType = await vasType('Customer Pickup');
    const id = await contract([
      fee('Ecommerce order', 'Shipment', 'Per SO', 'SO', 3),
      fee('Customer pickup', 'VAS', 'Operation', 'Operation Value', 1.75, { vasTypeId: pickupType }),
    ]);
    await shippedSo();
    await shippedSo();
    const p1 = await shippedSo(PICKUP);
    const p2 = await shippedSo({ carrier: 'Customer Pickup', shippingService: null });
    // Not yet picked up: no charge.
    await shippedSo({ ...PICKUP, status: 'Ready to Ship', shippedAt: null });
    const b = await bill(id);
    expect(b.lines['Ecommerce order']).toMatchObject({ quantity: 2, total: 6 });
    expect(b.lines['Customer pickup']).toMatchObject({ quantity: 2, total: 3.5 });
    expect(b.detail['Customer pickup']?.refs.sort()).toEqual([p1, p2].sort());
    expect(b.total).toBe(9.5);
  });

  it('a pickup logged by hand for the same order bills once', async () => {
    const pickupType = await vasType('Customer Pickup');
    const id = await contract([
      fee('Customer pickup', 'VAS', 'Operation', 'Operation Value', 1.75, { vasTypeId: pickupType }),
    ]);
    const p1 = await shippedSo(PICKUP);
    await shippedSo(PICKUP);
    await w.db.insert(schema.vasOperations).values({
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      vasTypeId: pickupType,
      operationAt: AT,
      calculationType: 'Vas Quantity',
      value: 1,
      referenceOrderType: 'Shipment Order',
      referenceNumber: p1,
    });
    const b = await bill(id);
    expect(b.lines['Customer pickup']).toMatchObject({ quantity: 2, total: 3.5 });
  });

  it('a Shipment fee can price pickups with Charge If "SO - Is Customer Pickup"', async () => {
    const id = await contract([
      fee('Ecommerce order', 'Shipment', 'Per SO', 'SO', 3, {
        conditions: [{ field: 'isCustomerPickup', comparator: 'equals', value: false }],
      }),
      fee('Pickup order', 'Shipment', 'Per SO', 'SO', 1.75, {
        conditions: [{ field: 'isCustomerPickup', comparator: 'equals', value: true }],
      }),
    ]);
    await shippedSo();
    await shippedSo(PICKUP);
    await shippedSo(PICKUP);
    const b = await bill(id);
    expect(b.lines['Ecommerce order']).toMatchObject({ quantity: 1, total: 3 });
    expect(b.lines['Pickup order']).toMatchObject({ quantity: 2, total: 3.5 });
  });
});

describe('F-06: restocking a second or later return unit bills the additional item fee', () => {
  async function shippedOrder(qty: number): Promise<{ orderId: string; lineId: string }> {
    const id = await packedOrder(qty);
    await shipOrders(w.db, w.ctx, { orderIds: [id], requireLabel: false });
    const line = (
      await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, id)).limit(1)
    )[0];
    return { orderId: id, lineId: line!.id };
  }

  async function rmaReceived(
    qty: number,
    items: { quantity: number; disposition: 'Restock' | 'Damaged' | 'Dispose' }[],
  ): Promise<string> {
    const { orderId, lineId } = await shippedOrder(qty);
    const rma = await insertRma(w.db, ctx, {
      shipmentOrderId: orderId,
      lines: [{ orderLineId: lineId, quantity: qty }],
    });
    const damageReasonId = (
      await w.db
        .insert(schema.lookupValues)
        .values({ type: 'damage_reason', name: `Damaged ${rma.rmaCode}` })
        .returning()
    )[0]!.id;
    await receiveRma(
      w.db,
      ctx,
      receiveRmaSchema.parse({
        returnOrderId: rma.id,
        stationLocationId: w.loc.returns,
        items: items.map((i) => ({
          productId: w.productId,
          ...i,
          ...(i.disposition === 'Damaged' ? { damageReasonId } : {}),
        })),
      }),
    );
    return rma.rmaCode;
  }

  it('creates the $0.50 charge per extra restocked unit, never for the first unit', async () => {
    const extraType = await vasType('Return Additional Item');
    const id = await contract([
      fee('Return additional item', 'VAS', 'Operation', 'Operation Value', 0.5, { vasTypeId: extraType }),
    ]);
    const three = await rmaReceived(3, [{ quantity: 3, disposition: 'Restock' }]);
    await rmaReceived(1, [{ quantity: 1, disposition: 'Restock' }]);
    // First unit restocked (covered), one damaged (not restocked), one disposed, then a restock: 1 extra.
    const mixed = await rmaReceived(4, [
      { quantity: 1, disposition: 'Restock' },
      { quantity: 1, disposition: 'Damaged' },
      { quantity: 1, disposition: 'Dispose' },
      { quantity: 1, disposition: 'Restock' },
    ]);
    await dbRun(w.db, sql`UPDATE receipts SET received_at = ${AT} WHERE type = 'Return'`);
    const b = await bill(id);
    expect(b.lines['Return additional item']).toMatchObject({ quantity: 3, total: 1.5 });
    expect(new Set(b.detail['Return additional item']?.refs)).toEqual(new Set([three, mixed]));
  });
});
