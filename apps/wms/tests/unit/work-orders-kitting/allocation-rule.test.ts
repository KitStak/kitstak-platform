/**
 * Work order component picking follows the allocation algorithm of the work order's job type
 * (fix list F-74, DUDE WO1462: picking split one component over three lots, oldest first,
 * including an 8 unit remnant, although the "fewest lots" rule should take one lot).
 * FEFO stays the fallback when the job type has no algorithm or none of its rules apply, and
 * explicitly chosen source rows are honoured as before.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OrderByClause, RuleCondition } from '@/lib/domain-types';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { createWorkOrder } from '@/server/repositories/work-orders';
import { allocateWorkOrderWith } from '@/server/repositories/work-orders-commands';
import { buildPickLists } from '@/server/repositories/work-orders-ops';
import { locationRow } from '../foundation/domain/fixtures';
import { createKitWorld, stock, woInput, type KitWorld } from './kit-world';

let w: KitWorld;
let rack: { r1: string; r2: string; r3: string };

const mkLoc = async (code: string, extra: Partial<typeof schema.locations.$inferInsert> = {}) =>
  (
    await w.db
      .insert(schema.locations)
      .values(locationRow(w.warehouseId, code, { areaType: 'Storage', ...extra }))
      .returning()
  )[0].id;

const lot = async (locationId: string, lotNumber: string, expiryDate: string, qty: number) =>
  (
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId,
      qty,
      lotNumber,
      expiryDate,
      receivedAt: `${expiryDate.slice(0, 4)}-01-01T00:00:00.000Z`,
    })
  ).bucket;

/** WO1462 shape: oldest lot is a small remnant, one newer lot covers the whole need. */
async function wo1462Stock() {
  await lot(rack.r1, 'L1-REMNANT', '2027-01-31', 8);
  await lot(rack.r2, 'L2', '2027-06-30', 40);
  await lot(rack.r3, 'L3', '2027-12-31', 100);
}

async function useAlgorithm(rule: {
  conditions?: RuleCondition[];
  inventoryConditions?: RuleCondition[];
  orderBy: OrderByClause[];
}): Promise<string> {
  const algo = (
    await w.db
      .insert(schema.algorithms)
      .values({ name: 'DUDE fewest lots', warehouseId: w.warehouseId, kind: 'Allocation' })
      .returning()
  )[0];
  await w.db.insert(schema.algorithmRules).values({
    algorithmId: algo.id,
    sequence: 1,
    name: 'Fewest lots',
    conditions: rule.conditions ?? [],
    inventoryConditions: rule.inventoryConditions ?? [],
    orderBy: rule.orderBy,
  });
  await w.db
    .update(schema.jobTypes)
    .set({ allocationAlgorithmId: algo.id })
    .where(eq(schema.jobTypes.id, w.woJobTypeId));
  return algo.id;
}

const FEWEST_LOTS: OrderByClause[] = [{ field: 'freeInventory', dir: 'desc' }];

/** 30 kits: 60 × MLT-WIDGET-01 (the lots under test) and 30 × MLT-GADGET-02. */
async function pickingWo(components?: unknown[]) {
  return await createWorkOrder(
    w.db,
    w.wctx,
    woInput(w, {
      code: 'WO1462',
      type: 'Work Order with Picking',
      requestedQty: 30,
      components: components ?? [{ componentProductId: w.productId }, { componentProductId: w.product2Id }],
    }),
  );
}

/** Picking tasks of the widget component: [lot, qty] in task order. */
async function widgetPicks(woId: string): Promise<[string | null, number][]> {
  const rows = await w.db
    .select()
    .from(schema.tasks)
    .where(
      and(
        eq(schema.tasks.workOrderId, woId),
        eq(schema.tasks.taskType, 'Picking'),
        eq(schema.tasks.productId, w.productId),
      ),
    )
    .orderBy(schema.tasks.sequence);
  return rows.map((t) => [t.lotNumber, t.plannedQty]);
}

beforeEach(async () => {
  w = await createKitWorld();
  rack = { r1: await mkLoc('R-01'), r2: await mkLoc('R-02'), r3: await mkLoc('R-03') };
  await stock(w, w.product2Id, 50);
});
afterEach(() => w.close());

describe('work order picking honours the job type allocation algorithm (F-74)', () => {
  it('WO1462: the fewest lots rule takes the one lot that covers the need, not the remnant', async () => {
    await wo1462Stock();
    const algoId = await useAlgorithm({ orderBy: FEWEST_LOTS });
    const wo = await pickingWo();
    const res = await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(res.status).toBe('In Process');
    expect(await widgetPicks(wo.id)).toEqual([['L3', 60]]);
    const allocs = await w.db
      .select()
      .from(schema.inventoryAllocations)
      .where(eq(schema.inventoryAllocations.workOrderId, wo.id));
    expect(allocs.every((a) => a.algorithmId === algoId)).toBe(true);
    expect(allocs.every((a) => a.ruleName === 'Fewest lots')).toBe(true);
  });

  it('uses the algorithm of the job type chosen for picking', async () => {
    await wo1462Stock();
    await useAlgorithm({ orderBy: FEWEST_LOTS });
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id, { jobTypeId: w.woJobTypeId });
    expect(await widgetPicks(wo.id)).toEqual([['L3', 60]]);
  });

  it('applies the rule inventory conditions: no stock from areas the rule excludes', async () => {
    // Earliest expiry sits on a pick face; the rule only allows Storage, ranked FEFO.
    const face = await mkLoc('PF-01', { type: 'Picking', areaType: 'Picking' });
    await lot(face, 'FACE', '2027-01-31', 100);
    await lot(rack.r2, 'RESERVE', '2027-06-30', 100);
    await useAlgorithm({
      inventoryConditions: [{ field: 'areaType', comparator: 'in', value: ['Storage'] }],
      orderBy: [{ field: 'inventoryExpiryDate', dir: 'asc' }],
    });
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([['RESERVE', 60]]);
  });

  it('selects the rule by work order facts (client)', async () => {
    await wo1462Stock();
    await useAlgorithm({
      conditions: [{ field: 'client', comparator: 'equals', value: w.clientId }],
      orderBy: FEWEST_LOTS,
    });
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([['L3', 60]]);
  });

  it('falls back to FEFO when no rule of the algorithm applies', async () => {
    await wo1462Stock();
    await useAlgorithm({
      conditions: [{ field: 'client', comparator: 'equals', value: w.otherClientId }],
      orderBy: FEWEST_LOTS,
    });
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([
      ['L1-REMNANT', 8],
      ['L2', 40],
      ['L3', 12],
    ]);
  });

  it('keeps FEFO when the job type has no allocation algorithm', async () => {
    await wo1462Stock();
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([
      ['L1-REMNANT', 8],
      ['L2', 40],
      ['L3', 12],
    ]);
  });

  it("does not fall back to the warehouse's other allocation algorithms", async () => {
    await wo1462Stock();
    const other = (
      await w.db
        .insert(schema.algorithms)
        .values({ name: 'Order picking', warehouseId: w.warehouseId, kind: 'Allocation' })
        .returning()
    )[0];
    await w.db.insert(schema.algorithmRules).values({
      algorithmId: other.id,
      sequence: 1,
      name: 'Largest first',
      conditions: [],
      inventoryConditions: [],
      orderBy: FEWEST_LOTS,
    });
    const wo = await pickingWo();
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect((await widgetPicks(wo.id)).map(([l]) => l)).toEqual(['L1-REMNANT', 'L2', 'L3']);
  });

  it('honours an explicitly chosen source over the algorithm', async () => {
    await wo1462Stock();
    await useAlgorithm({ orderBy: FEWEST_LOTS });
    const wo = await pickingWo([
      { componentProductId: w.productId, locationId: rack.r2, lotNumber: 'L2' },
      { componentProductId: w.product2Id },
    ]);
    // L2 holds 40 of the 60 needed: the chosen source is not swapped for the bigger L3.
    const res = await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(res.status).toBe('Shortage');
    expect(res.shortageQty).toBe(20);
  });

  it('honours an attribute-only choice (lot) and ranks within it by the algorithm', async () => {
    await lot(rack.r1, 'L2', '2027-06-30', 10);
    await lot(rack.r2, 'L2', '2027-06-30', 70);
    await lot(rack.r3, 'L3', '2027-12-31', 100);
    await useAlgorithm({ orderBy: FEWEST_LOTS });
    const wo = await pickingWo([
      { componentProductId: w.productId, lotNumber: 'L2' },
      { componentProductId: w.product2Id },
    ]);
    await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    expect(await widgetPicks(wo.id)).toEqual([['L2', 60]]);
  });

  it('the pick list preview shows what the algorithm would pick', async () => {
    await wo1462Stock();
    await useAlgorithm({ orderBy: FEWEST_LOTS });
    const wo = await pickingWo();
    const lists = await buildPickLists(w.db, w.wctx.scope, [wo.id], false);
    const widget = lists[0]?.lines.filter((l) => l.sku === 'MLT-WIDGET-01') ?? [];
    expect(widget.map((l) => [l.lotNumber, l.quantity])).toEqual([['L3', 60]]);
  });
});
