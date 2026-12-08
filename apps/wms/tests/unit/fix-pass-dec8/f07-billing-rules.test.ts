/**
 * Fix list F-07 (P0, 3PL Billing fees / header): the real rate card can be expressed.
 *
 * 1. "First piece included, $0.50 each additional": a pricing mode that counts pieces per order.
 * 2. One-time fees (setup $500, programming $700 on a date): billed once, kept on a recalculated
 *    bill, skipped by later periods.
 * 3. A bill day: monthly periods run from the 1st, the next auto-run follows it, and storage can
 *    count the snapshot taken on the bill day.
 * 4. Kitting: each kit build is billable activity for a Work Order "Per Build" fee.
 * 5. Carrier label cost passed through as a bill line, with an optional markup.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import {
  contractSchema,
  FEE_DEFAULTS,
  feeSchema,
  firstPeriod,
  isScheduledPeriod,
  lastClosedPeriod,
  periodContaining,
  priceFormula,
} from '@/lib/grid-defs/organization/billing';
import { calculateContracts, nextAutoRun } from '@/server/repositories/billing-reports';
import { priceFee, type Activity, type EngineFee } from '@/server/repositories/billing-engine';
import { createContract, createFee, feesOf, updateContract } from '@/server/repositories/billing';
import { createWorld, type World } from '../foundation/domain/fixtures';

const baseFee: EngineFee = {
  id: 'fee',
  name: 'Additional piece',
  operationType: 'Shipment',
  calculationType: null,
  feeBy: 'Per Product',
  chargeBy: 'Product (UOM Quantity)',
  vasTypeId: null,
  useMinPrice: false,
  minPrice: null,
  useMaxPrice: false,
  maxPrice: null,
  splitDay: null,
  standardRate: 0.5,
  alternateRate: null,
  conditions: [],
  tiers: [{ fromQty: 2, toQty: null, rate: 0.5 }],
  pricingMode: 'additionalPiece',
};
const piece = (ref: string | null, quantity: number, extra: Partial<Activity> = {}): Activity => ({
  quantity,
  activityDate: '2026-12-01',
  referenceNumber: ref,
  sku: 'SKU',
  lpNumber: null,
  facts: {},
  ...extra,
});

describe('F-07: each additional piece', () => {
  it('includes the first piece of each order and charges every later one', () => {
    // SO1: 1 piece; SO2: 2 + 1 pieces on two lines; SO3: 4 pieces.
    const out = priceFee(baseFee, [piece('SO1', 1), piece('SO2', 2), piece('SO2', 1), piece('SO3', 4)]);
    expect(out.total).toBe(2.5); // 0 + 2 × 0.50 + 3 × 0.50
    const line = out.lines.find((l) => !l.isDetail)!;
    expect(line.quantity).toBe(5);
    expect(line.unitPrice).toBe(0.5);
    expect(line.note).toBe('First 1 per order included: 8 in 3 orders, 5 additional');
    const details = out.lines.filter((l) => l.isDetail).map((l) => [l.referenceNumber, l.totalPrice, l.note]);
    expect(details).toEqual([
      ['SO1', 0, '1 included'],
      ['SO2', 0.5, '1 included'],
      ['SO2', 0.5, null],
      ['SO3', 1.5, '1 included'],
    ]);
  });

  it('honours a larger included count and the minimum price', () => {
    const fee = { ...baseFee, tiers: [{ fromQty: 3, toQty: null, rate: 1 }], useMinPrice: true, minPrice: 5 };
    expect(priceFee(fee, [piece('A', 3), piece('B', 2)]).total).toBe(5); // 1 additional, raised to the minimum
    expect(priceFee(fee, [piece('A', 9)]).total).toBe(7);
  });

  it('validates the fee and previews one order', () => {
    const ok = feeSchema.safeParse({
      ...FEE_DEFAULTS,
      name: 'Each additional piece',
      operationType: 'Shipment',
      feeBy: 'Per Product',
      chargeBy: 'Product (UOM Quantity)',
      pricingMode: 'additionalPiece',
      tiers: [{ fromQty: 2, toQty: null, rate: 0.5 }],
    });
    expect(ok.success).toBe(true);
    const none = feeSchema.safeParse({
      ...FEE_DEFAULTS,
      name: 'Nothing included',
      operationType: 'Shipment',
      feeBy: 'Per Product',
      chargeBy: 'Product (UOM Quantity)',
      pricingMode: 'additionalPiece',
      tiers: [{ fromQty: 1, toQty: null, rate: 0.5 }],
    });
    expect(none.success).toBe(false);
    const storage = feeSchema.safeParse({
      ...FEE_DEFAULTS,
      name: 'Storage',
      operationType: 'Storage',
      calculationType: 'At Period End',
      feeBy: 'Location',
      chargeBy: 'Location',
      pricingMode: 'additionalPiece',
      tiers: [{ fromQty: 2, toQty: null, rate: 0.5 }],
    });
    expect(storage.success).toBe(false);
    expect(priceFormula(3, [{ fromQty: 2, toQty: null, rate: 0.5 }], 'additionalPiece')).toBe(
      '3 in one order − 1 included = 2 × 0.50 = 1.00',
    );
  });
});

describe('F-07: carrier label cost pass-through', () => {
  it('bills each label at its own cost plus the markup', () => {
    const fee: EngineFee = {
      ...baseFee,
      name: 'Postage',
      feeBy: 'Per Label',
      chargeBy: 'Label Cost',
      pricingMode: 'perUnit',
      tiers: [{ fromQty: 1, toQty: null, rate: 0 }],
      markupPct: 10,
    };
    const out = priceFee(fee, [piece('SO6', 1, { cost: 13.7 }), piece('SO7', 1, { cost: 8 })]);
    expect(out.total).toBe(23.87); // 15.07 + 8.80
    const line = out.lines.find((l) => !l.isDetail)!;
    expect(line.note).toBe('Carrier label cost passed through with 10% markup');
    expect(out.lines.filter((l) => l.isDetail).map((l) => [l.totalPrice, l.note])).toEqual([
      [15.07, 'Label cost 13.70 + 10%'],
      [8.8, 'Label cost 8.00 + 10%'],
    ]);
  });
});

describe('F-07: bill day periods', () => {
  it('runs monthly periods from the bill day, with a short first period', () => {
    expect(periodContaining('2026-11-30', 'Monthly', '2026-11-30', 1)).toEqual({
      start: '2026-11-30',
      end: '2026-12-01',
    });
    expect(periodContaining('2026-11-30', 'Monthly', '2026-12-20', 1)).toEqual({
      start: '2026-12-01',
      end: '2027-01-01',
    });
    expect(lastClosedPeriod('2026-11-30', 'Monthly', '2027-01-01', 1)).toEqual({
      start: '2026-12-01',
      end: '2027-01-01',
    });
    expect(firstPeriod('2026-11-30', 'Monthly', 1)).toEqual({ start: '2026-11-30', end: '2026-12-01' });
    // Without a bill day nothing changes: 11/30 to 12/29.
    expect(periodContaining('2026-11-30', 'Monthly', '2026-12-20')).toEqual({
      start: '2026-11-30',
      end: '2026-12-30',
    });
    expect(periodContaining('2026-11-30', 'Monthly', '2026-12-20', null)).toEqual({
      start: '2026-11-30',
      end: '2026-12-30',
    });
    // A start on the bill day itself has no short period.
    expect(periodContaining('2026-12-01', 'Monthly', '2026-12-01', 1)).toEqual({
      start: '2026-12-01',
      end: '2027-01-01',
    });
    expect(
      isScheduledPeriod(
        { calcStartDate: '2026-11-30', frequency: 'Monthly', billDay: 1 },
        {
          start: '2026-11-30',
          end: '2026-12-01',
        },
      ),
    ).toBe(true);
  });

  it('accepts a bill day on monthly contracts only', () => {
    const base = {
      name: 'X',
      clientId: 'c',
      warehouseId: 'w',
      calcStartDate: '2026-11-30',
    };
    expect(contractSchema.safeParse({ ...base, frequency: 'Monthly', billDay: 1 }).success).toBe(true);
    expect(contractSchema.safeParse({ ...base, frequency: 'Weekly', billDay: 1 }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, frequency: 'Monthly', billDay: 31 }).success).toBe(false);
  });
});

describe('F-07: the trial rate card on one contract', () => {
  let w: World;
  let auth: AuthContext;
  let master = 7_000;
  const actor = () => ({ userId: w.userId, source: 'Web' });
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

  const contract = async (billDay: number | null) =>
    await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: 'BTGC 3PL',
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-30',
        frequency: 'Monthly',
        billDay,
      }),
    );

  /** A shipped order with one label and its pieces. */
  const order = async (code: string, pieces: number, labelCost: number, shippedAt: string) => {
    const so = (
      await w.db
        .insert(schema.shipmentOrders)
        .values({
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
          totalQuantity: pieces,
          totalWeightOz: 8,
          salesPrice: 10,
          orderDate: shippedAt,
          shippedAt,
        })
        .returning()
    )[0]!;
    const sh = (
      await w.db
        .insert(schema.shipments)
        .values({
          orderId: so.id,
          warehouseId: w.warehouseId,
          clientId: w.clientId,
          carrierCode: 'ups',
          serviceName: 'Ground',
          trackingNumber: `1Z${code}`,
          weight: 8,
          length: 6,
          width: 6,
          height: 6,
          shippingCost: labelCost,
          labelCreatedAt: shippedAt,
        })
        .returning()
    )[0]!;
    await w.db.insert(schema.shipmentItems).values({
      shipmentId: sh.id,
      orderLineId: `${code}-1`,
      productId: w.productId,
      packType: 'Each',
      quantity: pieces,
    });
  };

  const snapshot = async (at: string, locationId: string) =>
    await w.db.insert(schema.inventorySnapshots).values({
      snapshotAt: at,
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId,
      status: 'Stock',
      packType: 'Each',
      uomQty: 4,
      packQty: 4,
    });

  const build = async (qty: number, at: string, cancelledAt: string | null = null) => {
    master += 1;
    await w.db.insert(schema.receipts).values({
      masterId: master,
      type: 'Kitting',
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      packType: 'Each',
      quantity: qty,
      uomQuantity: qty,
      locationId: w.loc.storageA,
      receivedBy: w.userId,
      receivedAt: at,
      cancelledAt,
    });
  };

  const lines = async (reportId: string) =>
    await w.db
      .select()
      .from(schema.billingReportLines)
      .where(eq(schema.billingReportLines.reportId, reportId));
  const byFee = async (reportId: string) =>
    Object.fromEntries(
      (await lines(reportId)).filter((l) => !l.isDetail).map((l) => [l.feeName, l.adjustedPrice]),
    );
  const notes = async (reportId: string) =>
    Object.fromEntries((await lines(reportId)).filter((l) => !l.isDetail).map((l) => [l.feeName, l.note]));

  it('bills the whole rate card on the 1st, once for setup and programming', async () => {
    const c = await contract(1);
    for (const input of [
      fee('Order fee', 'Shipment', 'Per SO', 'SO', 3),
      fee('Each additional piece', 'Shipment', 'Per Product', 'Product (UOM Quantity)', 0.5, {
        pricingMode: 'additionalPiece',
        tiers: [{ fromQty: 2, toQty: null, rate: 0.5 }],
      }),
      fee('Setup', 'Recurring', 'Recurring', 'Recurring', 500, { chargeOneTime: true }),
      fee('Programming', 'Recurring', 'Recurring', 'Recurring', 700, {
        chargeOneTime: true,
        chargeOn: '2026-12-15',
      }),
      fee('Training', 'Recurring', 'Recurring', 'Recurring', 100, {
        chargeOneTime: true,
        chargeOn: '2027-01-15',
      }),
      fee('Storage', 'Storage', 'Location', 'Location', 10, { calculationType: 'On Bill Day' }),
      fee('Kitting', 'Work Order', 'Per Build', 'Kit (UOM Quantity)', 0.25),
      fee('Postage', 'Shipment', 'Per Label', 'Label Cost', 0, { markupPct: 0 }),
    ])
      await createFee(w.db, auth, actor(), c.id, input);

    // The header's next auto-run follows the bill day: 12/01, for the short first period 11/30.
    const header = await nextAutoRun(
      w.db,
      {
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-30',
        frequency: 'Monthly',
        billDay: 1,
        approvalStatus: 'Approved',
      },
      new Date('2026-11-30T18:00:00.000Z'),
    );
    expect(header).toEqual({ periodStart: '2026-11-30', periodEnd: '2026-11-30', runDay: '2026-12-01' });
    const december = await nextAutoRun(
      w.db,
      {
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-30',
        frequency: 'Monthly',
        billDay: 1,
        approvalStatus: 'Approved',
      },
      new Date('2026-12-10T18:00:00.000Z'),
    );
    expect(december).toEqual({ periodStart: '2026-12-01', periodEnd: '2026-12-31', runDay: '2027-01-01' });

    // December (Chicago days): two orders, a build (and one undone), snapshots on 12/01 and 12/31.
    await order('SO1', 1, 13.7, '2026-12-02T16:00:00.000Z');
    await order('SO2', 3, 8, '2026-12-03T16:00:00.000Z');
    await build(4, '2026-12-04T16:00:00.000Z');
    await build(9, '2026-12-05T16:00:00.000Z', '2026-12-05T17:00:00.000Z');
    await snapshot('2026-12-01T06:02:00.000Z', w.loc.storageA);
    await snapshot('2026-12-31T06:02:00.000Z', w.loc.storageA);
    await snapshot('2026-12-31T06:02:00.000Z', w.loc.storageB);

    const jan1 = new Date('2027-01-01T18:00:00.000Z');
    const dec = (await calculateContracts(w.db, auth, actor(), { ids: [c.id], mode: 'lastClosed' }, jan1))
      .reports[0]!;
    expect([dec.periodStart, dec.periodEnd]).toEqual(['2026-12-01', '2026-12-31']);
    expect(dec.status).toBe('Successful');
    expect(await byFee(dec.reportId)).toEqual({
      'Order fee': 6,
      'Each additional piece': 1,
      Setup: 500,
      Programming: 700,
      Training: 0,
      Storage: 10,
      Kitting: 1,
      Postage: 21.7,
    });
    expect(dec.totalPrice).toBe(1239.7);
    expect((await notes(dec.reportId)).Training).toBe('One-time fee due 01/15/2027');
    expect((await notes(dec.reportId)).Setup).toBe('One-time fee');

    // Recalculating the same bill keeps the one-time fees.
    const again = (
      await calculateContracts(
        w.db,
        auth,
        actor(),
        { ids: [c.id], mode: 'lastClosed', replaceDrafts: true },
        jan1,
      )
    ).reports[0]!;
    expect(again.reportId).toBe(dec.reportId);
    expect((await byFee(again.reportId)).Setup).toBe(500);
    expect(again.totalPrice).toBe(1239.7);

    // January skips setup and programming, and bills training on its day.
    const feb1 = new Date('2027-02-01T18:00:00.000Z');
    const jan = (await calculateContracts(w.db, auth, actor(), { ids: [c.id], mode: 'lastClosed' }, feb1))
      .reports[0]!;
    expect([jan.periodStart, jan.periodEnd]).toEqual(['2027-01-01', '2027-01-31']);
    const janFees = await byFee(jan.reportId);
    expect([janFees.Setup, janFees.Programming, janFees.Training]).toEqual([0, 0, 100]);
    expect((await notes(jan.reportId)).Setup).toBe('One-time fee already billed');
  });

  it('keeps contracts without a bill day on the calc start day, and locks the bill day once billed', async () => {
    const c = await contract(null);
    await createFee(w.db, auth, actor(), c.id, fee('Order fee', 'Shipment', 'Per SO', 'SO', 3));
    const row = (
      await w.db.select().from(schema.billingContracts).where(eq(schema.billingContracts.id, c.id))
    )[0]!;
    expect(row.billDay).toBeNull();
    expect(row.nextPeriodStart).toBe('2026-12-30');
    const header = await nextAutoRun(
      w.db,
      { ...row, approvalStatus: 'Approved' },
      new Date('2026-12-10T18:00:00.000Z'),
    );
    expect(header).toEqual({ periodStart: '2026-11-30', periodEnd: '2026-12-29', runDay: '2026-12-30' });

    const withDay = await updateContract(
      w.db,
      auth,
      actor(),
      c.id,
      contractSchema.parse({
        name: 'BTGC 3PL',
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-30',
        frequency: 'Monthly',
        billDay: 1,
        version: row.version,
      }),
    );
    const after = (
      await w.db.select().from(schema.billingContracts).where(eq(schema.billingContracts.id, c.id))
    )[0]!;
    expect(after.billDay).toBe(1);
    expect(after.nextPeriodStart).toBe('2026-12-01');
    await calculateContracts(
      w.db,
      auth,
      actor(),
      { ids: [c.id], mode: 'lastClosed' },
      new Date('2026-12-02T18:00:00.000Z'),
    );
    await expect(
      updateContract(
        w.db,
        auth,
        actor(),
        c.id,
        contractSchema.parse({
          name: 'BTGC 3PL',
          clientId: w.clientId,
          warehouseId: w.warehouseId,
          calcStartDate: '2026-11-30',
          frequency: 'Monthly',
          billDay: 5,
          version: withDay.version,
        }),
      ),
    ).rejects.toThrow(/bill day are locked/);
  });

  it('shows the new rules on the fee list', async () => {
    const c = await contract(1);
    await createFee(
      w.db,
      auth,
      actor(),
      c.id,
      fee('Each additional piece', 'Shipment', 'Per Product', 'Product (UOM Quantity)', 0.5, {
        pricingMode: 'additionalPiece',
        tiers: [{ fromQty: 2, toQty: null, rate: 0.5 }],
      }),
    );
    await createFee(
      w.db,
      auth,
      actor(),
      c.id,
      fee('Postage', 'Shipment', 'Per Label', 'Label Cost', 0, { markupPct: 15 }),
    );
    await createFee(
      w.db,
      auth,
      actor(),
      c.id,
      fee('Programming', 'Recurring', 'Recurring', 'Recurring', 700, {
        chargeOneTime: true,
        chargeOn: '2026-12-15',
      }),
    );
    const views = Object.fromEntries((await feesOf(w.db, c.id)).map((f) => [f.name, f]));
    expect(views['Each additional piece']!.pricingMode).toBe('additionalPiece');
    expect(views['Each additional piece']!.priceStrip).toBe('0.50 per Product after the first 1 per order');
    expect(views.Postage!.priceStrip).toBe('Carrier label cost + 15%');
    expect(views.Postage!.markupPct).toBe(15);
    expect(views.Programming!.chargeOn).toBe('2026-12-15');
    // A charge date without "charge one time" is refused.
    expect(
      feeSchema.safeParse({
        ...FEE_DEFAULTS,
        name: 'Monthly',
        operationType: 'Recurring',
        feeBy: 'Recurring',
        chargeBy: 'Recurring',
        chargeOn: '2026-12-15',
        tiers: [{ fromQty: 1, toQty: null, rate: 5 }],
      }).success,
    ).toBe(false);
  });
});
