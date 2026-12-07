/**
 * Fix list F-05 (P0, 3PL Billing > fee conditions): border quantities bill exactly once.
 *
 * Receiving fees read "weight < 40" and "weight > 40", so a 40 lb case matched neither; storage
 * tiers read 1-99 / 99-499 / 499-inf, so 99 and 499 showed in two tiers. Tiers are now inclusive
 * on both ends with no overlap and no gap (1-99 / 100-499 / 500+), and saving a fee warns when
 * its Charge If leaves a gap with, or double matches, another fee of the same family.
 * Product Weight conditions are saved in ounces, so the saved value 40 below reads 2.5 lb (40 oz);
 * the condition dialog now takes pounds (rate-card-audit.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import {
  conditionCoverageWarnings,
  conditionText,
  chargeIfFieldsFor,
  contractSchema,
  FEE_DEFAULTS,
  feeSchema,
  priceQuantity,
  tierIndexFor,
  validateTiers,
  type CoverageFee,
} from '@/lib/grid-defs/organization/billing';
import { evaluateConditions } from '@/server/domain/conditions';
import { createContract, createFee, updateFee } from '@/server/repositories/billing';
import { createWorld, type World } from '../foundation/domain/fixtures';

const STORAGE = [
  { fromQty: 1, toQty: 99, rate: 3 },
  { fromQty: 100, toQty: 499, rate: 2 },
  { fromQty: 500, toQty: null, rate: 1 },
];
/** The rate card from the report: 99 and 499 printed in two tiers. */
const OVERLAPPING = [
  { fromQty: 1, toQty: 99, rate: 3 },
  { fromQty: 99, toQty: 499, rate: 2 },
  { fromQty: 499, toQty: null, rate: 1 },
];

describe('F-05: tiers are contiguous and never overlap', () => {
  it('puts 99 and 499 in exactly one tier, and fractions between tiers in the next one', () => {
    for (const tiers of [STORAGE, OVERLAPPING]) {
      expect(tierIndexFor(99, tiers)).toBe(0);
      expect(tierIndexFor(99.5, tiers)).toBe(1);
      expect(tierIndexFor(100, tiers)).toBe(1);
      expect(tierIndexFor(499, tiers)).toBe(1);
      expect(tierIndexFor(500, tiers)).toBe(2);
    }
    // Tier base: the whole count is priced at one tier's rate, so a border count picks one rate.
    expect(priceQuantity(99, STORAGE, 'tierBase').parts).toEqual([
      { fromQty: 1, toQty: 99, quantity: 99, rate: 3, amount: 297 },
    ]);
    expect(priceQuantity(499, STORAGE, 'tierBase').parts).toEqual([
      { fromQty: 100, toQty: 499, quantity: 499, rate: 2, amount: 998 },
    ]);
    // Graduated: each unit is billed once; 99 never reaches the second tier.
    expect(priceQuantity(99, STORAGE, 'graduated').parts).toHaveLength(1);
    const at499 = priceQuantity(499, STORAGE, 'graduated');
    expect(at499.parts.map((p) => p.quantity)).toEqual([99, 400]);
    expect(at499.total).toBe(99 * 3 + 400 * 2);
    const at500 = priceQuantity(500, STORAGE, 'graduated');
    expect(at500.parts.map((p) => p.quantity)).toEqual([99, 400, 1]);
  });

  it('shows a saved overlapping rate card as the ranges the engine bills, without changing it', () => {
    // 99 to 499 is billed as 100 to 499: the bill line never prints 99 in two tiers.
    expect(priceQuantity(499, OVERLAPPING, 'graduated').parts.map((p) => [p.fromQty, p.toQty])).toEqual([
      [1, 99],
      [100, 499],
    ]);
    expect(priceQuantity(600, OVERLAPPING, 'tierBase').parts[0]).toMatchObject({ fromQty: 500, toQty: null });
    expect(priceQuantity(600, OVERLAPPING, 'graduated').total).toBe(
      priceQuantity(600, STORAGE, 'graduated').total,
    );
  });

  it('shows a saved gapped rate card as the ranges the engine bills', () => {
    // 1-99 then 150-499: the engine bills 100-149 in the second charge, so the line reads 100 to 499.
    const gapped = [
      { fromQty: 1, toQty: 99, rate: 3 },
      { fromQty: 150, toQty: 499, rate: 2 },
    ];
    expect(
      priceQuantity(120, gapped, 'graduated').parts.map((p) => [p.fromQty, p.toQty, p.quantity]),
    ).toEqual([
      [1, 99, 99],
      [100, 499, 21],
    ]);
    expect(priceQuantity(120, gapped, 'tierBase').parts[0]).toMatchObject({ fromQty: 100, toQty: 499 });
    // A fractional start that meets the previous Up to keeps its own From.
    const fractional = [
      { fromQty: 1, toQty: 99, rate: 3 },
      { fromQty: 99.5, toQty: 499, rate: 2 },
    ];
    expect(priceQuantity(200, fractional, 'graduated').parts[1]).toMatchObject({ fromQty: 99.5 });
  });

  it('never offers LP Weight, which billing does not load, but still reads and validates saved ones', () => {
    for (const op of ['Receiving', 'Return', 'Storage'] as const) {
      expect(chargeIfFieldsFor(op).map((f) => f.key)).not.toContain('lpWeight');
      expect(chargeIfFieldsFor(op, { includeUnused: true }).map((f) => f.key)).toContain('lpWeight');
    }
    expect(conditionText({ field: 'lpWeight', comparator: 'gt', value: 10 })).toContain(
      'LP Weight (not used by billing)',
    );
    const saved = feeSchema.safeParse({
      ...FEE_DEFAULTS,
      name: 'LP weight surcharge',
      operationType: 'Receiving',
      feeBy: 'Unit',
      chargeBy: 'Each',
      rate: 1,
      conditions: [{ field: 'lpWeight', comparator: 'gt', value: 10 }],
    });
    expect(saved.success ? [] : saved.error.issues.filter((i) => i.path.includes('field'))).toEqual([]);
  });

  it('refuses tiers that overlap or leave a gap, and accepts 1-99 / 100-499 / 500+', () => {
    expect(validateTiers(STORAGE)).toBeNull();
    expect(validateTiers(OVERLAPPING)).toBe(
      'Charge 2 overlaps charge 1: 99 would fall in both. Start charge 2 at 100',
    );
    expect(
      validateTiers([
        { fromQty: 1, toQty: 99, rate: 3 },
        { fromQty: 150, toQty: null, rate: 2 },
      ]),
    ).toBe('Charge 2 leaves a gap after charge 1 ends at 99. Start charge 2 at 100');
    // Fractional units (volume, weight): the next charge starts after the previous Up to, within one unit.
    expect(
      validateTiers([
        { fromQty: 0, toQty: 10.5, rate: 1 },
        { fromQty: 11, toQty: null, rate: 2 },
      ]),
    ).toBeNull();
  });

  it('refuses an overlapping rate card through the fee schema the fee editor posts', () => {
    const parsed = feeSchema.safeParse({
      ...FEE_DEFAULTS,
      name: 'Pallet storage',
      operationType: 'Storage',
      calculationType: 'At Peak Inventory',
      feeBy: 'LP',
      chargeBy: 'LP',
      pricingMode: 'tierBase',
      tiers: OVERLAPPING,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message)).toContain(
      'Charge 2 overlaps charge 1: 99 would fall in both. Start charge 2 at 100',
    );
  });
});

describe('F-05: Charge If thresholds on one fee family', () => {
  const receiving = (name: string, conditions: CoverageFee['conditions']): CoverageFee => ({
    name,
    operationType: 'Receiving',
    feeBy: 'Per Product',
    chargeBy: 'Product (UOM Quantity)',
    conditions,
  });
  const light = receiving('Light case', [{ field: 'productWeight', comparator: 'lt', value: 40 }]);
  const heavyGt = receiving('Heavy case', [{ field: 'productWeight', comparator: 'gt', value: 40 }]);
  const heavyGte = receiving('Heavy case', [{ field: 'productWeight', comparator: 'gte', value: 40 }]);

  it('a 40 lb case matches exactly one of "< 40" and ">= 40"', () => {
    const matching = [light, heavyGte].filter((f) =>
      evaluateConditions(f.conditions as never, { productWeight: 40 }, 'All'),
    );
    expect(matching.map((f) => f.name)).toEqual(['Heavy case']);
    expect(conditionCoverageWarnings(heavyGte, [light])).toEqual([]);
  });

  it('warns that "< 40" and "> 40" bill a 40 lb case under neither fee', () => {
    expect(conditionCoverageWarnings(heavyGt, [light])).toEqual([
      'Product Weight of exactly 2.5 lb (40 oz) matches neither "Light case" nor "Heavy case", so it is not billed.',
    ]);
  });

  it('warns that "<= 40" and ">= 40" bill a 40 lb case twice, and reports range gaps and overlaps', () => {
    const lightLte = receiving('Light case', [{ field: 'productWeight', comparator: 'lte', value: 40 }]);
    expect(conditionCoverageWarnings(heavyGte, [lightLte])).toEqual([
      'Product Weight of exactly 2.5 lb (40 oz) matches both "Light case" and "Heavy case", so it is billed twice.',
    ]);
    const mid = receiving('Mid case', [{ field: 'productWeight', comparator: 'between', value: [30, 60] }]);
    expect(conditionCoverageWarnings(mid, [light, heavyGt])).toEqual([
      'Product Weight from 1.875 lb (30 oz) to 2.5 lb (40 oz) matches both "Light case" and "Mid case", so it is billed twice.',
      'Product Weight from 2.5 lb (40 oz) to 3.75 lb (60 oz) matches both "Mid case" and "Heavy case", so it is billed twice.',
    ]);
    const veryHeavy = receiving('Very heavy', [{ field: 'productWeight', comparator: 'gt', value: 70 }]);
    expect(conditionCoverageWarnings(veryHeavy, [light])).toEqual([
      'Product Weight between 2.5 lb (40 oz) and 4.375 lb (70 oz) matches neither "Light case" nor "Very heavy", so it is not billed.',
    ]);
  });

  it('does not compare fees of another family or with different other conditions', () => {
    const shipping = { ...heavyGt, operationType: 'Shipment', feeBy: 'Per SO', chargeBy: 'SO' };
    expect(conditionCoverageWarnings(shipping, [light])).toEqual([]);
    const hazmatHeavy = receiving('Hazmat heavy', [
      { field: 'productWeight', comparator: 'gt', value: 40 },
      { field: 'isHazmat', comparator: 'equals', value: true },
    ]);
    expect(conditionCoverageWarnings(hazmatHeavy, [light])).toEqual([]);
  });
});

describe('F-05: the fee editor (server side)', () => {
  let w: World;
  let auth: AuthContext;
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

  const receivingFee = (name: string, comparator: 'lt' | 'gt' | 'gte') =>
    feeSchema.parse({
      ...FEE_DEFAULTS,
      name,
      operationType: 'Receiving',
      feeBy: 'Per Product',
      chargeBy: 'Product (UOM Quantity)',
      pricingMode: 'perUnit',
      conditions: [{ field: 'productWeight', comparator, value: 40 }],
      tiers: [{ fromQty: 1, toQty: null, rate: 0.5 }],
    });

  it('saves the fee but returns a warning for the 40 lb gap, and none once it is closed', async () => {
    const c = await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: 'Weights',
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-01',
        frequency: 'Monthly',
      }),
    );
    const first = await createFee(w.db, auth, actor(), c.id, receivingFee('Light case', 'lt'));
    expect(first.warnings).toEqual([]);
    const heavy = await createFee(w.db, auth, actor(), c.id, receivingFee('Heavy case', 'gt'));
    expect(heavy.warnings).toEqual([
      'Product Weight of exactly 2.5 lb (40 oz) matches neither "Light case" nor "Heavy case", so it is not billed.',
    ]);
    const fixed = await updateFee(w.db, auth, actor(), c.id, heavy.id, receivingFee('Heavy case', 'gte'));
    expect(fixed.warnings).toEqual([]);
  });
});
