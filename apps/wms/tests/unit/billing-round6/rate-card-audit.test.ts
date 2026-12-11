/**
 * Follow-ups to fix list F-05: a read-only audit of saved rate cards, and the Charge If weight unit.
 *
 * Saved tiers in the old overlapping form (1 to 99, then 99 to 499) bill correctly but fail
 * validateTiers on the next edit, so the audit lists them with the corrected tiers (which must
 * bill the same amounts). It also lists Charge If families with gaps or double matches, and
 * weight conditions whose ounce value looks like it was typed in pounds. Product Weight is
 * products.weight_oz: the condition dialog used to show no unit, so 40 typed for "40 lb" saved
 * 40 oz. It now takes pounds and saves ounces.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import {
  conditionCoverageWarnings,
  conditionText,
  coverageFamilies,
  lbToOz,
  ozToLb,
  priceQuantity,
  tierBoundaryIssue,
  validateTiers,
  weightText,
  withOneTime,
  type CoverageFee,
} from '@/lib/grid-defs/organization/billing';
import {
  auditRateCards,
  auditRateCardsReadOnly,
  tierCheck,
  weightUnitCheck,
} from '@/server/repositories/billing-audit';
import { createWorld, type World } from '../foundation/domain/fixtures';

const OVERLAPPING = [
  { fromQty: 1, toQty: 99, rate: 3 },
  { fromQty: 99, toQty: 499, rate: 2 },
  { fromQty: 499, toQty: null, rate: 1 },
];
const GAPPED = [
  { fromQty: 1, toQty: 99, rate: 3 },
  { fromQty: 150, toQty: 499, rate: 2 },
  { fromQty: 500, toQty: null, rate: 1 },
];
const CONTIGUOUS = [
  { fromQty: 1, toQty: 99, rate: 3 },
  { fromQty: 100, toQty: 499, rate: 2 },
  { fromQty: 500, toQty: null, rate: 1 },
];

describe('tier audit (validateTiers on saved tiers)', () => {
  it('classifies each boundary with the rule validateTiers uses', () => {
    expect(tierBoundaryIssue(99, 99)).toBe('overlap');
    expect(tierBoundaryIssue(99, 50)).toBe('overlap');
    expect(tierBoundaryIssue(99, 100)).toBeNull();
    expect(tierBoundaryIssue(99, 99.5)).toBeNull();
    expect(tierBoundaryIssue(99, 150)).toBe('gap');
  });

  it('passes contiguous tiers and reports overlaps with the corrected tiers', () => {
    expect(tierCheck(CONTIGUOUS)).toBeNull();
    const check = tierCheck(OVERLAPPING)!;
    expect(check.kinds).toEqual(['overlap', 'overlap']);
    expect(check.problem).toBe(validateTiers(OVERLAPPING));
    expect(check.corrected).toEqual(CONTIGUOUS);
    expect(check.correctedProblem).toBeNull();
  });

  it('reports gaps, and reads tiers in From order like the engine', () => {
    const check = tierCheck([...GAPPED].reverse())!;
    expect(check.kinds).toEqual(['gap']);
    expect(check.tiers).toEqual(GAPPED);
    expect(check.corrected).toEqual(CONTIGUOUS);
  });

  it('corrected tiers bill exactly the amounts the saved tiers bill today', () => {
    // Amounts, quantities and rates only: a gapped card's bill line printed "150 to 499" while
    // billing from 100; the corrected card prints the range it bills.
    const billed = (q: number, tiers: typeof CONTIGUOUS, mode: 'graduated' | 'tierBase') => {
      const { total, parts } = priceQuantity(q, tiers, mode);
      return { total, parts: parts.map((p) => [p.quantity, p.rate, p.amount, p.toQty]) };
    };
    for (const saved of [OVERLAPPING, GAPPED]) {
      const corrected = [...tierCheck(saved)!.corrected];
      for (const mode of ['graduated', 'tierBase'] as const)
        for (const q of [1, 50, 99, 99.5, 100, 120, 149, 150, 499, 500, 1234])
          expect(billed(q, corrected, mode)).toEqual(billed(q, saved, mode));
    }
    expect(priceQuantity(120, OVERLAPPING, 'tierBase')).toEqual(priceQuantity(120, CONTIGUOUS, 'tierBase'));
  });

  it('flags a correction that still fails for a manual fix', () => {
    const check = tierCheck([
      { fromQty: 1, toQty: 99, rate: 3 },
      { fromQty: 99, toQty: 99, rate: 2 },
    ])!;
    expect(check.corrected[1]).toEqual({ fromQty: 100, toQty: 99, rate: 2 });
    expect(check.correctedProblem).toBe('Charge 2: Up to must be at least From');
  });

  it('reports other tier errors as "other"', () => {
    const check = tierCheck([
      { fromQty: 1, toQty: null, rate: 3 },
      { fromQty: 100, toQty: 200, rate: 2 },
    ])!;
    expect(check.kinds).toEqual(['other']);
    expect(check.problem).toBe('Charge 1: only the last charge can be open-ended');
  });
});

const receiving = (name: string, conditions: CoverageFee['conditions']): CoverageFee => ({
  name,
  operationType: 'Receiving',
  calculationType: null,
  feeBy: 'Receipt',
  chargeBy: 'Unit',
  vasTypeId: null,
  conditions,
});

describe('Charge If family audit (shared with the save warnings)', () => {
  const light = receiving('Light case', [{ field: 'productWeight', comparator: 'lt', value: 40 }]);
  const heavy = receiving('Heavy case', [{ field: 'productWeight', comparator: 'gt', value: 40 }]);
  const bulky = receiving('Bulky', [{ field: 'productVolume', comparator: 'lte', value: 1000 }]);
  const huge = receiving('Huge', [{ field: 'productVolume', comparator: 'gte', value: 1000 }]);
  const flat = receiving('Flat', []);

  it('lists each family once, with the same warnings saving any of its fees shows', () => {
    const families = coverageFamilies([light, heavy, bulky, huge, flat]);
    expect(families.map((f) => [f.label, f.fees])).toEqual([
      ['Product Weight', ['Light case', 'Heavy case']],
      ['Product Volume', ['Bulky', 'Huge']],
    ]);
    expect(families[0]!.warnings).toEqual([
      'Product Weight of exactly 2.5 lb (40 oz) matches neither "Light case" nor "Heavy case", so it is not billed.',
    ]);
    expect(families[0]!.warnings).toEqual(conditionCoverageWarnings(light, [heavy, bulky, huge, flat]));
    expect(families[0]!.warnings).toEqual(conditionCoverageWarnings(heavy, [light, bulky, huge, flat]));
    expect(families[1]!.warnings).toEqual([
      'Product Volume of exactly 1000 matches both "Bulky" and "Huge", so it is billed twice.',
    ]);
  });

  it('keeps families with no warnings, and drops single-fee families', () => {
    const atLeast = receiving('Heavy case', [{ field: 'productWeight', comparator: 'gte', value: 40 }]);
    expect(coverageFamilies([light, atLeast])).toEqual([
      { field: 'productWeight', label: 'Product Weight', fees: ['Light case', 'Heavy case'], warnings: [] },
    ]);
    expect(coverageFamilies([light, bulky])).toEqual([]);
  });
});

describe('Charge If weights: typed in pounds, saved in ounces', () => {
  it('converts pounds to ounces and back without changing saved values', () => {
    expect(lbToOz(40)).toBe(640);
    expect(lbToOz(2.5)).toBe(40);
    expect(lbToOz(0.5)).toBe(8);
    expect(ozToLb(40)).toBe(2.5);
    expect(ozToLb(5)).toBe(0.3125);
    expect(weightText(40)).toBe('2.5 lb (40 oz)');
  });

  it('reads saved weight conditions in both units, and other numbers as typed', () => {
    expect(conditionText({ field: 'productWeight', comparator: 'gt', value: 40 })).toBe(
      'Product Weight greater than 2.5 lb (40 oz)',
    );
    expect(conditionText({ field: 'soTotalWeight', comparator: 'between', value: [16, 80] })).toBe(
      'Total Weight between 1 lb (16 oz) and 5 lb (80 oz)',
    );
    expect(conditionText({ field: 'productVolume', comparator: 'gt', value: 40 })).toBe(
      'Product Volume greater than 40',
    );
    expect(conditionText({ field: 'productWeight', comparator: 'isEmpty', value: null })).toBe(
      'Product Weight is empty',
    );
  });
});

describe('weight unit heuristic', () => {
  /** Cases of 10 to 60 lb, in ounces. */
  const cases = [10, 15, 20, 25, 30, 35, 40, 45, 50, 60].map((lb) => lb * 16);
  /** Small items of 2 to 64 oz. */
  const small = [2, 4, 6, 8, 12, 20, 24, 30, 48, 64];

  it('says "likely" when the saved value barely splits the items but the pounds reading does', () => {
    const check = weightUnitCheck({ field: 'productWeight', comparator: 'gt', value: 40 }, cases)!;
    expect(check.verdict).toBe('likely');
    expect(check.savedShare).toBe(1);
    expect(check.poundsShare).toBe(0.3);
    expect(check.valuesOz).toEqual([40]);
  });

  it('skips values the data says are ounces, and values that are plainly ounces', () => {
    // 10 oz splits small items; 10 lb would put them all below it.
    expect(weightUnitCheck({ field: 'productWeight', comparator: 'lt', value: 10 }, small)).toBeNull();
    // Whole pounds already converted, just under a pound, and above any pounds threshold.
    for (const value of [32, 15.99, 200])
      expect(weightUnitCheck({ field: 'productWeight', comparator: 'gt', value }, cases)).toBeNull();
    // Not a weight, not a threshold, no number.
    expect(weightUnitCheck({ field: 'productVolume', comparator: 'gt', value: 40 }, cases)).toBeNull();
    expect(weightUnitCheck({ field: 'productWeight', comparator: 'isEmpty', value: null }, cases)).toBeNull();
    expect(weightUnitCheck({ field: 'productWeight', comparator: 'gt', value: 'x' }, cases)).toBeNull();
  });

  it('leaves the rest for review: too few weighed items, or both readings split them', () => {
    const few = weightUnitCheck({ field: 'productWeight', comparator: 'gt', value: 40 }, [640, 0, 800])!;
    expect(few.verdict).toBe('review');
    expect(few.sample).toBe(2);
    expect(few.savedShare).toBeNull();
    const mixed = [...small, ...cases];
    const both = weightUnitCheck({ field: 'productWeight', comparator: 'gt', value: 20 }, mixed)!;
    expect(both.verdict).toBe('review');
  });

  it('reads both ends of a between', () => {
    const check = weightUnitCheck({ field: 'soTotalWeight', comparator: 'between', value: [20, 40] }, cases)!;
    expect(check.verdict).toBe('likely');
    expect(check.savedShare).toBe(0);
    expect(check.poundsShare).toBe(0.5);
  });
});

describe('auditRateCards on a warehouse database', () => {
  let w: World;
  beforeEach(async () => {
    w = await createWorld();
  }, 60_000);
  afterEach(() => w.close());

  /** Saved straight into the tables, as old rate cards were, without the fee schema's checks. */
  const seed = async () => {
    const contract = (
      await w.db
        .insert(schema.billingContracts)
        .values({
          name: 'Acme 2026',
          clientId: w.clientId,
          warehouseId: w.warehouseId,
          calcStartDate: '2026-11-01',
          frequency: 'Monthly',
        })
        .returning()
    )[0]!;
    // Fees are listed in the order they were made. Rows made within the same millisecond would tie and
    // fall back to their random ids, so each fee gets its own second (architecture finding AF-30).
    let made = 0;
    const fee = async (
      name: string,
      conditions: { field: string; comparator: string; value: unknown }[],
      tiers: readonly { fromQty: number; toQty: number | null; rate: number }[],
      pricingMode: 'graduated' | 'tierBase' | 'perUnit' = 'graduated',
    ) => {
      const row = (
        await w.db
          .insert(schema.billingFees)
          .values({
            contractId: contract.id,
            name,
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, made++)).toISOString(),
            operationType: 'Receiving',
            feeBy: 'Receipt',
            chargeBy: 'Unit',
            pricingMode,
            conditions: withOneTime(conditions, false, pricingMode) as never,
          })
          .returning()
      )[0]!;
      if (tiers.length)
        await w.db.insert(schema.billingFeeTiers).values(tiers.map((t) => ({ feeId: row.id, ...t })));
      return row;
    };
    await fee('Storage tiers', [], OVERLAPPING, 'tierBase');
    await fee('Clean tiers', [], CONTIGUOUS);
    // A single-rate fee's extra rows are never read as ranges.
    await fee('Per unit', [], OVERLAPPING, 'perUnit');
    await fee(
      'Light case',
      [{ field: 'productWeight', comparator: 'lt', value: 40 }],
      [{ fromQty: 1, toQty: null, rate: 1 }],
    );
    await fee(
      'Heavy case',
      [{ field: 'productWeight', comparator: 'gt', value: 40 }],
      [{ fromQty: 1, toQty: null, rate: 2 }],
    );
    // The client's products weigh 10 to 60 lb.
    const products = await w.db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(eq(schema.products.clientId, w.clientId));
    for (const [i, p] of products.entries())
      await w.db
        .update(schema.products)
        .set({ weightOz: (10 + i * 10) * 16 })
        .where(eq(schema.products.id, p.id));
    for (let i = 0; i < 6; i += 1)
      await w.db.insert(schema.products).values({
        clientId: w.clientId,
        sku: `CASE-${i}`,
        barcode: `CASE-${i}`,
        name: `Case ${i}`,
        category: 'General',
        weightOz: (15 + i * 9) * 16,
        lengthIn: 10,
        widthIn: 10,
        heightIn: 10,
        price: 1,
        status: 'Active',
      });
    return contract;
  };

  it('lists overlapping tiers, the weight family gap and the pounds-looking weight', async () => {
    const contract = await seed();
    const audit = await auditRateCardsReadOnly(w.db);
    expect(audit.contracts).toBe(1);
    expect(audit.fees).toBe(5);
    expect(audit.tiers).toHaveLength(1);
    expect(audit.tiers[0]).toMatchObject({
      contractId: contract.id,
      contract: 'Acme 2026',
      fee: 'Storage tiers',
      pricingMode: 'tierBase',
      kinds: ['overlap', 'overlap'],
      corrected: CONTIGUOUS,
      correctedProblem: null,
    });
    expect(audit.families).toEqual([
      expect.objectContaining({
        contract: 'Acme 2026',
        fees: ['Light case', 'Heavy case'],
        warnings: [
          'Product Weight of exactly 2.5 lb (40 oz) matches neither "Light case" nor "Heavy case", so it is not billed.',
        ],
      }),
    ]);
    expect(audit.weights.map((x) => [x.fee, x.condition, x.verdict])).toEqual([
      ['Light case', 'Product Weight less than 2.5 lb (40 oz)', 'likely'],
      ['Heavy case', 'Product Weight greater than 2.5 lb (40 oz)', 'likely'],
    ]);
    expect(audit.weights[0]!.client).toBeTruthy();
  });

  it('writes nothing, and its read only transaction refuses writes', async () => {
    await seed();
    const count = async () =>
      (await w.db.select({ n: sql<number>`count(*)::int` }).from(schema.billingFeeTiers))[0]!.n;
    const before = await count();
    const plain = await auditRateCards(w.db);
    expect(await auditRateCardsReadOnly(w.db)).toEqual(plain);
    expect(await count()).toBe(before);
    await expect(
      w.db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION READ ONLY`);
        await tx.delete(schema.billingFeeTiers);
      }),
    ).rejects.toThrow();
    expect(await count()).toBe(before);
  });
});
