/**
 * Several source rows per work order component (DUDE WO1437: 9,360 units needed, largest lot 3,744).
 * Pure planning / form / scan helpers, then the full without-picking flow on a migrated DB.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { planSources } from '@/lib/grid-defs/work-orders/source-suggest';
import { sourceScanGroups } from '@/lib/grid-defs/work-orders/kit-steps';
import { sourceLabel } from '@/lib/grid-defs/work-orders/wo-coverage';
import {
  componentSourceSchema,
  sourceLinesOf,
  workOrderInputSchema,
} from '@/lib/grid-defs/work-orders/work-order-model';
import {
  coverage,
  lineProblem,
  linesFromValue,
  orderedLines,
  suggestedLines,
  toggleLine,
  toSourceLine,
} from '@/components/work-orders/wizard/source-pick';
import {
  EMPTY_FORM,
  EMPTY_SOURCE,
  sourceFromLines,
  stepBlockReason,
  toInput,
  validateForm,
  type WoForm,
} from '@/components/work-orders/wizard/wo-form';
import type { StockBucket } from '@/components/work-orders/wo-client';
import { createWorkOrder, getWorkOrderDetail, updateWorkOrder } from '@/server/repositories/work-orders';
import { createKit } from '@/server/repositories/work-orders-commands';
import { createKitWorld, onHandAt, woInput, type KitWorld } from './kit-world';

const bucket = (
  id: string,
  freeQty: number,
  lotNumber: string,
  expiryDate: string | null = null,
): StockBucket => ({
  id,
  locationId: `loc-${id}`,
  locationCode: `A-${id}`,
  lpId: null,
  lpNumber: null,
  lotNumber,
  expiryDate,
  productionDate: null,
  onHand: freeQty,
  freeQty,
  status: 'Stock',
  lockedBy: null,
});

const DUDE = [
  bucket('3', 3744, 'L3', '2027-09-01'),
  bucket('1', 3744, 'L1', '2027-03-01'),
  bucket('2', 3744, 'L2', '2027-06-01'),
];

describe('planSources / suggestedLines', () => {
  it('uses one row when it covers the need', () => {
    const plan = planSources(DUDE, 1000);
    expect(plan.lines.map((l) => [l.bucket.id, l.qty])).toEqual([['1', 1000]]);
    expect(plan.shortQty).toBe(0);
  });

  it('splits FEFO across lots when no single lot is big enough (WO1437)', () => {
    const plan = planSources(DUDE, 9360);
    expect(plan.lines.map((l) => [l.bucket.lotNumber, l.qty])).toEqual([
      ['L1', 3744],
      ['L2', 3744],
      ['L3', 1872],
    ]);
    expect(plan.shortQty).toBe(0);
  });

  it('reports what usable stock cannot cover and skips count-locked rows', () => {
    const locked = { ...bucket('9', 50_000, 'LX'), lockedBy: 'CP-1' };
    const plan = planSources([...DUDE, locked], 12_000);
    expect(plan.lines.some((l) => l.bucket.id === '9')).toBe(false);
    expect(plan.shortQty).toBe(12_000 - 3 * 3744);
  });

  it('returns nothing for no need', () => {
    expect(planSources(DUDE, 0)).toEqual({ lines: [], shortQty: 0 });
  });
});

describe('source dialog state', () => {
  it('a newly ticked row offers what is still missing, capped at its free stock', () => {
    let lines = toggleLine([], DUDE[1], 9360);
    expect(lines[0]?.qty).toBe(3744);
    lines = toggleLine(lines, DUDE[2], 9360);
    lines = toggleLine(lines, DUDE[0], 9360);
    expect(lines.map((l) => l.qty)).toEqual([3744, 3744, 1872]);
    expect(coverage(lines, 9360)).toEqual({ chosen: 9360, need: 9360, short: 0, extra: 0 });
    expect(toggleLine(lines, DUDE[2], 9360).map((l) => l.bucketId)).toEqual(['1', '3']);
  });

  it('flags units above free stock or below 1', () => {
    const [line] = toggleLine([], DUDE[1], 10);
    expect(lineProblem({ ...line, qty: 5000 }, DUDE[1])).toMatch(/only 3744 free/);
    expect(lineProblem({ ...line, qty: 0 }, DUDE[1])).toMatch(/Enter the units/);
    expect(lineProblem(line, undefined)).toMatch(/no longer has free stock/);
    expect(lineProblem(line, DUDE[1])).toBeNull();
  });

  it('orders chosen rows first-expiring first and restores saved rows', () => {
    const picked = [DUDE[0], DUDE[2], DUDE[1]].reduce<ReturnType<typeof toggleLine>>(
      (ls, b) => toggleLine(ls, b, 9360),
      [],
    );
    expect(orderedLines(picked, DUDE).map((l) => l.lotNumber)).toEqual(['L1', 'L2', 'L3']);
    const saved = sourceFromLines(suggestedLines(DUDE, 9360));
    expect(linesFromValue(saved, DUDE, 9360).map((l) => [l.bucketId, l.qty])).toEqual([
      ['1', 3744],
      ['2', 3744],
      ['3', 1872],
    ]);
    // A source saved without units (one row) gives the whole need.
    const single = {
      ...EMPTY_SOURCE,
      locationId: 'loc-2',
      locationCode: 'A-2',
      lotNumber: 'L2',
      expiryDate: '2027-06-01',
    };
    expect(linesFromValue(single, DUDE, 100).map((l) => [l.bucketId, l.qty])).toEqual([['2', 100]]);
  });
});

describe('wizard form with several sources', () => {
  const comps = [{ productId: 'p1', sku: 'DW-FP-M-18', bomQty: 18 }];
  const form = (sources: WoForm['sources']): WoForm => ({
    ...EMPTY_FORM,
    warehouseId: 'wh',
    clientId: 'cl',
    code: 'WO1437',
    type: 'Work Order without Picking',
    kitProductId: 'kit',
    requestedQty: 520,
    sources,
  });

  it('sends every row with its units, the flat fields repeating the first', () => {
    const src = sourceFromLines(suggestedLines(DUDE, 9360).map(toSourceLine));
    const input = toInput(form({ p1: src }), ['p1']) as {
      components: { locationId: string; sources: unknown[] }[];
    };
    expect(input.components[0]?.locationId).toBe('loc-1');
    expect(input.components[0]?.sources).toHaveLength(3);
    const res = validateForm(form({ p1: src }), comps);
    expect(res.ok).toBe(true);
  });

  it('blocks rows that give less than the work order needs (the old "All sources assigned" with one short lot)', () => {
    const short = sourceFromLines([{ ...suggestedLines(DUDE, 9360)[0]! }]);
    const res = validateForm(form({ p1: short }), comps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors['components.p1']).toMatch(/3,744 of 9,360 DW-FP-M-18/);
    expect(stepBlockReason(form({ p1: short }), comps, 'kit')).toMatch(/add another lot or bin/);
  });

  it('keeps accepting a single source saved without units', () => {
    const single = { ...EMPTY_SOURCE, locationId: 'loc-1', locationCode: 'A-1' };
    expect(validateForm(form({ p1: single }), comps).ok).toBe(true);
  });
});

describe('model and scan helpers', () => {
  it('copies the first row into the flat fields and refuses the same row twice', () => {
    const row = { locationId: 'L', lotNumber: 'A', qty: 5 };
    const parsed = componentSourceSchema.parse({
      componentProductId: 'p',
      sources: [row, { ...row, lotNumber: 'B' }],
    });
    expect(parsed.locationId).toBe('L');
    expect(parsed.lotNumber).toBe('A');
    expect(componentSourceSchema.safeParse({ componentProductId: 'p', sources: [row, row] }).success).toBe(
      false,
    );
  });

  it('reads a stored component as rows', () => {
    const flat = {
      locationId: 'L',
      lpId: null,
      lotNumber: 'A',
      expiryDate: null,
      productionDate: null,
      totalQty: 40,
    };
    expect(sourceLinesOf(flat)).toEqual([
      { locationId: 'L', lpId: null, lotNumber: 'A', expiryDate: null, productionDate: null, qty: 40 },
    ]);
    expect(sourceLinesOf({ ...flat, locationId: null })).toEqual([]);
  });

  it('asks for one scan per source location, rows of one component included', () => {
    const groups = sourceScanGroups(
      [
        {
          id: 'c1',
          locationCode: 'A-01',
          lpNumber: null,
          sources: [
            { locationCode: 'A-01', lpNumber: null },
            { locationCode: 'B-02', lpNumber: 'LP9' },
          ],
        },
        { id: 'c2', locationCode: 'A-01', lpNumber: null },
      ],
      false,
      null,
    );
    expect(groups.map((g) => [g.label, g.componentIds])).toEqual([
      ['A-01', ['c1', 'c2']],
      ['B-02', ['c1']],
    ]);
    expect(groups[1]?.codes).toContain('LP9');
  });

  it('labels a split source with each row and its units', () => {
    expect(
      sourceLabel(
        {
          locationCode: 'A-01',
          lpNumber: null,
          lotNumber: 'L1',
          allocatedQty: 0,
          consumedQty: 0,
          sources: [
            { locationCode: 'A-01', lpNumber: null, lotNumber: 'L1', qty: 3744 },
            { locationCode: 'A-02', lpNumber: null, lotNumber: 'L2', qty: 616 },
          ],
        },
        false,
      ),
    ).toBe('A-01 · lot L1 × 3,744, A-02 · lot L2 × 616');
  });
});

describe('without picking: one component drawn from several lots (DB)', () => {
  let w: KitWorld;
  beforeEach(async () => {
    w = await createKitWorld();
    // MLT-WIDGET-01 (2 per kit): lot L1 at A-01-01 (6), lot L2 at A-02-01 (8). Gadget: plenty.
    const add = (productId: string, locationId: string, qty: number, lotNumber: string | null) =>
      ledger.add(w.db, w.ctx, {
        warehouseId: w.warehouseId,
        clientId: w.clientId,
        productId,
        locationId,
        qty,
        lotNumber,
      });
    await add(w.productId, w.loc.storageA, 6, 'L1');
    await add(w.productId, w.loc.storageB, 8, 'L2');
    await add(w.product2Id, w.loc.storageA, 20, null);
  });
  afterEach(() => w.close());

  const input = () =>
    woInput(w, {
      requestedQty: 7, // 14 widgets: no single lot holds them
      components: [
        {
          componentProductId: w.productId,
          sources: [
            { locationId: w.loc.storageA, lotNumber: 'L1', qty: 6 },
            { locationId: w.loc.storageB, lotNumber: 'L2', qty: 8 },
          ],
        },
        { componentProductId: w.product2Id, locationId: w.loc.storageA },
      ],
    });

  it('saves the rows, reports them on the detail and builds every kit from both lots', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, input());
    const stored = (
      await w.db
        .select()
        .from(schema.workOrderComponents)
        .where(eq(schema.workOrderComponents.workOrderId, wo.id))
    ).find((c) => c.componentProductId === w.productId);
    expect(stored?.locationId).toBe(w.loc.storageA);
    expect(stored?.sources.map((s) => [s.lotNumber, s.qty])).toEqual([
      ['L1', 6],
      ['L2', 8],
    ]);

    const detail = await getWorkOrderDetail(w.db, w.scope, wo.id);
    const widget = detail.components.find((c) => c.componentProductId === w.productId);
    expect(widget?.sources.map((s) => [s.locationCode, s.freeQty])).toEqual([
      ['A-01-01', 6],
      ['A-02-01', 8],
    ]);
    expect(widget?.availableQty).toBe(14);
    expect(widget?.shortQty).toBe(0);

    const res = await createKit(w.db, w.wctx, {
      workOrderId: wo.id,
      qty: 7,
      locationId: w.kittingLocId,
      lpId: null,
      lotNumber: null,
      expiryDate: null,
      productionDate: null,
      sourceScan: 'A-01-01, A-02-01',
    });
    expect(res.status).toBe('Completed');
    expect(await onHandAt(w, w.productId, w.loc.storageA)).toBe(0);
    expect(await onHandAt(w, w.productId, w.loc.storageB)).toBe(0);
    expect(await onHandAt(w, w.kitId, w.kittingLocId)).toBe(7);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('never consumes from a lot that was not chosen', async () => {
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 50,
      lotNumber: 'OTHER',
    });
    const wo = await createWorkOrder(w.db, w.wctx, input());
    await createKit(w.db, w.wctx, {
      workOrderId: wo.id,
      qty: 7,
      locationId: w.kittingLocId,
      lpId: null,
      lotNumber: null,
      expiryDate: null,
      productionDate: null,
    });
    const other = (
      await w.db.select().from(schema.inventory).where(eq(schema.inventory.productId, w.productId))
    ).find((b) => b.lotNumber === 'OTHER');
    expect(other?.onHand).toBe(50);
  });

  it('rejects a scan of a bin that is not one of the rows', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, input());
    await expect(
      createKit(w.db, w.wctx, {
        workOrderId: wo.id,
        qty: 1,
        locationId: w.kittingLocId,
        lpId: null,
        lotNumber: null,
        expiryDate: null,
        productionDate: null,
        sourceScan: 'KIT-01',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('logs a change of rows on edit', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, input());
    const edited = workOrderInputSchema.parse({
      ...input(),
      components: [
        {
          componentProductId: w.productId,
          sources: [
            { locationId: w.loc.storageB, lotNumber: 'L2', qty: 8 },
            { locationId: w.loc.storageA, lotNumber: 'L1', qty: 6 },
          ],
        },
        { componentProductId: w.product2Id, locationId: w.loc.storageA },
      ],
    });
    await updateWorkOrder(w.db, w.wctx, wo.id, wo.version, edited);
    const log = await w.db.select().from(schema.changeLog).where(eq(schema.changeLog.parentEntityId, wo.id));
    expect(log.some((l) => l.field === 'sources' && (l.toValue ?? '').startsWith('A-02-01 lot L2 × 8'))).toBe(
      true,
    );
  });
});
