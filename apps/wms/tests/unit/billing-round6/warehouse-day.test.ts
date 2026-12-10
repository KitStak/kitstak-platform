/**
 * Fix list F-02 (P0, 3PL Billing > Calculate): activity is dated in the warehouse time zone.
 *
 * The engine read a period of local days between UTC midnights, so anything done after about
 * 6 PM in Chicago landed on the next day: "Current period to date" on 11/30 billed $0.00 after a
 * full day of receiving, shipping and returns, while 11/30 to 12/01 billed it. Run with TZ=UTC
 * (the default setup) so a UTC assumption anywhere in the path shows up here.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { calculateContracts } from '@/server/repositories/billing-reports';
import { activityWindow, localDayIn } from '@/server/repositories/billing-engine';
import { createContract, createFee } from '@/server/repositories/billing';
import { draftBillsFor } from '@/server/repositories/vas';
import { createWorld, type World } from '../foundation/domain/fixtures';

/** 7 PM in Chicago on 11/30/2026 (CST, UTC-6) is 01:00 UTC on 12/01. */
const SEVEN_PM_CHICAGO_NOV30 = '2026-12-01T01:00:00.000Z';
/** 8:30 PM in Chicago on 11/30: "today" is still 11/30 in the warehouse. */
const NOW = new Date('2026-12-01T02:30:00.000Z');

describe('F-02: billing dates activity in the warehouse time zone', () => {
  let w: World;
  let auth: AuthContext;
  let master = 9_000;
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
    // The first in-memory database of a run builds the migrated template.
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

  const setup = async () => {
    const vasTypeId = (
      await w.db
        .insert(schema.lookupValues)
        .values({ type: 'vas_type', name: 'Labeling', meta: { calculationType: 'Vas Quantity' } })
        .returning()
    )[0]!.id;
    const c = await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: 'Chicago 3PL',
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-01',
        frequency: 'Monthly',
      }),
    );
    for (const input of [
      fee('Receiving', 'Receiving', 'Per Product', 'Product (UOM Quantity)', 1),
      fee('Returns', 'Return', 'Per Product', 'Product (UOM Quantity)', 1),
      fee('Shipping', 'Shipment', 'Per SO', 'SO', 1),
      fee('Labeling', 'VAS', 'Operation', 'Operation Value', 1, { vasTypeId }),
      fee('Storage', 'Storage', 'Location', 'Location', 1, { calculationType: 'Daily Accumulation' }),
    ])
      await createFee(w.db, auth, actor(), c.id, input);
    return { contractId: c.id, vasTypeId };
  };

  const receipt = async (type: 'Product Receive' | 'Return', qty: number, receivedAt: string) => {
    master += 1;
    await w.db.insert(schema.receipts).values({
      masterId: master,
      type,
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      packType: 'Each',
      quantity: qty,
      uomQuantity: qty,
      locationId: w.loc.receiving,
      receivedBy: w.userId,
      receivedAt,
    });
  };

  /** A full evening in Chicago on 11/30, every activity type billing reads, all after 6 PM local. */
  const eveningActivity = async (vasTypeId: string) => {
    await receipt('Product Receive', 5, SEVEN_PM_CHICAGO_NOV30);
    await receipt('Return', 2, '2026-12-01T01:10:00.000Z');
    await w.db.insert(schema.shipmentOrders).values({
      code: 'SO-EVENING',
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
      orderDate: '2026-11-30T20:00:00.000Z',
      shippedAt: '2026-12-01T01:20:00.000Z',
    });
    await w.db.insert(schema.vasOperations).values({
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      vasTypeId,
      operationAt: '2026-12-01T01:30:00.000Z',
      calculationType: 'Vas Quantity',
      value: 3,
    });
    await w.db.insert(schema.inventorySnapshots).values({
      snapshotAt: '2026-12-01T01:40:00.000Z',
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      status: 'Stock',
      packType: 'Each',
      uomQty: 4,
      packQty: 4,
    });
  };

  const consolidated = async (reportId: string) =>
    Object.fromEntries(
      (
        await w.db
          .select()
          .from(schema.billingReportLines)
          .where(eq(schema.billingReportLines.reportId, reportId))
      )
        .filter((l) => !l.isDetail)
        .map((l) => [l.feeName, l.quantity]),
    );
  const detailDates = async (reportId: string) =>
    new Set(
      (
        await w.db
          .select()
          .from(schema.billingReportLines)
          .where(eq(schema.billingReportLines.reportId, reportId))
      )
        .filter((l) => l.isDetail)
        .map((l) => l.activityDate),
    );

  it('reads a local-day period between local midnights, DST included', () => {
    expect(activityWindow({ start: '2026-11-30', end: '2026-12-01' }, 'America/Chicago')).toEqual({
      from: '2026-11-30T06:00:00.000Z',
      to: '2026-12-01T06:00:00.000Z',
    });
    // March 8, 2026: Chicago moves to CDT (UTC-5) during the day.
    expect(activityWindow({ start: '2026-03-08', end: '2026-03-09' }, 'America/Chicago')).toEqual({
      from: '2026-03-08T06:00:00.000Z',
      to: '2026-03-09T05:00:00.000Z',
    });
    expect(localDayIn('America/Chicago')(SEVEN_PM_CHICAGO_NOV30)).toBe('2026-11-30');
    expect(localDayIn('Not/AZone')(SEVEN_PM_CHICAGO_NOV30)).toBe('2026-12-01');
  });

  it('bills a 7 PM Chicago activity on 11/30 in "Current period to date" ending 11/30', async () => {
    const { contractId, vasTypeId } = await setup();
    await eveningActivity(vasTypeId);
    // 9 PM on 10/31 in Chicago is 03:00 UTC on 11/01: October activity, never November's.
    await receipt('Product Receive', 100, '2026-11-01T03:00:00.000Z');
    const out = await calculateContracts(w.db, auth, actor(), { ids: [contractId], mode: 'current' }, NOW);
    const bill = out.reports[0]!;
    expect([bill.periodStart, bill.periodEnd]).toEqual(['2026-11-01', '2026-11-30']);
    expect(bill.status).toBe('Successful');
    expect(bill.noActivity).toBe(false);
    expect(bill.timeZone).toBe('America/Chicago');
    expect(await consolidated(bill.reportId)).toMatchObject({
      Receiving: 5,
      Returns: 2,
      Shipping: 1,
      Labeling: 3,
      Storage: 1,
    });
    expect(bill.totalPrice).toBe(12);
    expect(await detailDates(bill.reportId)).toEqual(new Set(['2026-11-30']));
  });

  it('bills the evening in a one-day custom range 11/30 to 11/30, and not in 12/01', async () => {
    const { contractId, vasTypeId } = await setup();
    await eveningActivity(vasTypeId);
    const nov30 = (
      await calculateContracts(
        w.db,
        auth,
        actor(),
        { ids: [contractId], mode: 'custom', start: '2026-11-30', end: '2026-11-30' },
        NOW,
      )
    ).reports[0]!;
    expect(nov30.totalPrice).toBe(12);
    expect(nov30.noActivity).toBe(false);
    const dec1 = (
      await calculateContracts(
        w.db,
        auth,
        actor(),
        { ids: [contractId], mode: 'custom', start: '2026-12-01', end: '2026-12-01' },
        new Date('2026-12-02T18:00:00.000Z'),
      )
    ).reports[0]!;
    expect(dec1.totalPrice).toBe(0);
    // An empty bill is reported as such, never as a plain success.
    expect(dec1.noActivity).toBe(true);
  });

  it('finds the draft bill of a VAS operation done at 7 PM Chicago on the last day', async () => {
    const { contractId } = await setup();
    const bill = (await calculateContracts(w.db, auth, actor(), { ids: [contractId], mode: 'current' }, NOW))
      .reports[0]!;
    const hits = await draftBillsFor(w.db, {
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      operationAt: SEVEN_PM_CHICAGO_NOV30,
    });
    expect(hits.map((h) => h.id)).toEqual([bill.reportId]);
  });
});
