/**
 * Read-only audit of saved rate cards (3PL Billing contracts) in one WMS schema, for
 * `scripts/billing-rate-card-audit.ts`. Nothing here writes: every query is a SELECT, and
 * `auditRateCardsReadOnly` runs them in a READ ONLY transaction so a write would fail.
 *
 * It lists three things a person should review:
 *  1. fees whose saved tiers overlap or leave a gap under the inclusive, contiguous tier rule
 *     (validateTiers), with the corrected tiers, which bill the same amounts the engine bills today;
 *  2. fee families whose Charge If thresholds leave a gap or double match (coverageFamilies,
 *     the same check saving a fee warns with);
 *  3. weight conditions (saved in ounces) whose value looks like it was typed in pounds
 *     (weightUnitCheck; the heuristic is described there).
 */
import { asc, eq, sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import * as s from '@/server/db/schema';
import { dbAll } from '@/server/db/sql';
import { evaluateConditions } from '@/server/domain/conditions';
import {
  conditionText,
  coverageFamilies,
  isWeightChargeIf,
  nextTierFrom,
  OZ_PER_LB,
  splitOneTime,
  tierBoundaryIssue,
  validateTiers,
  type CoverageFee,
} from '@/lib/grid-defs/organization/billing';

/* ---------------- tiers ---------------- */

export interface AuditTier {
  readonly fromQty: number;
  readonly toQty: number | null;
  readonly rate: number;
}

export interface TierCheck {
  /** Boundaries that break the rule, in tier order; 'other' when only a non-boundary rule fails. */
  readonly kinds: readonly ('overlap' | 'gap' | 'other')[];
  /** validateTiers' message for the saved tiers (what the fee editor shows on the next save). */
  readonly problem: string;
  /** The saved tiers, in the order the engine reads them (by From). */
  readonly tiers: readonly AuditTier[];
  /** Each From moved to the unit after the previous Up to: the ranges the engine bills today. */
  readonly corrected: readonly AuditTier[];
  /** validateTiers' message for `corrected` when it still fails (needs a manual fix), else null. */
  readonly correctedProblem: string | null;
}

/**
 * Saved tiers that validateTiers refuses, with their correction, or null when they pass.
 * The correction keeps every Up to and rate and only moves a From that overlaps (99 then 99)
 * or leaves a gap (99 then 150) to the next unit (100). The engine already bills each tier
 * from the previous Up to (half-open ranges), so the corrected card bills the same amounts; only
 * a gapped card's bill line changes, from the saved From (150) to the From it bills from (100).
 */
export function tierCheck(
  saved: readonly { readonly fromQty: number | null; readonly toQty: number | null; readonly rate: number }[],
): TierCheck | null {
  const tiers: AuditTier[] = [...saved]
    .sort((a, c) => (a.fromQty ?? 0) - (c.fromQty ?? 0))
    .map((t) => ({ fromQty: t.fromQty ?? 1, toQty: t.toQty, rate: t.rate }));
  const problem = validateTiers(tiers);
  if (problem === null) return null;
  const kinds: ('overlap' | 'gap' | 'other')[] = [];
  const corrected = tiers.map((t, i) => {
    const prevTo = tiers[i - 1]?.toQty;
    if (prevTo === null || prevTo === undefined) return t;
    const issue = tierBoundaryIssue(prevTo, t.fromQty);
    if (!issue) return t;
    kinds.push(issue);
    return { ...t, fromQty: nextTierFrom(prevTo) };
  });
  return {
    kinds: kinds.length ? kinds : ['other'],
    problem,
    tiers,
    corrected,
    correctedProblem: validateTiers(corrected),
  };
}

/* ---------------- weight unit ---------------- */

/**
 * The largest weight a parcel carrier takes (UPS / FedEx: 150 lb). A threshold someone typed in
 * pounds is at most this number, so a saved value above 150 (oz, under 9.4 lb) can't be one.
 */
export const MAX_POUNDS_TYPED = 150;
/** Fewer weighed items than this and the data check is skipped (the condition is left for review). */
export const MIN_WEIGHT_SAMPLE = 5;
/** A share of items at or below this (or at or above 1 minus it) means the threshold barely splits them. */
export const ONE_SIDED_SHARE = 0.05;

const WEIGHT_COMPARATORS: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte', 'between']);

export interface WeightCondition {
  readonly field: string;
  readonly comparator: string;
  readonly value: unknown;
}

export interface WeightCheck {
  /** 'likely': the data says pounds; 'review': a small threshold the data can't settle. */
  readonly verdict: 'likely' | 'review';
  readonly reason: string;
  /** The saved thresholds (ounces). */
  readonly valuesOz: readonly number[];
  /** Share of the sample the condition matches as saved, and if its values were pounds; null without a sample. */
  readonly savedShare: number | null;
  readonly poundsShare: number | null;
  readonly sample: number;
}

const numberOf = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** A value someone clearly entered in ounces: whole pounds (32 = 2 lb) or just under them (15.99). */
const deliberateOunces = (oz: number): boolean => {
  const rest = Math.round((oz % OZ_PER_LB) * 10_000) / 10_000;
  return rest === 0 || rest >= OZ_PER_LB - 0.1;
};

const pct = (share: number): string => `${Math.round(share * 100)}%`;

/**
 * Does this weight condition look like its value was typed in pounds? Saved values are ounces
 * and, before the dialog said "lb", nothing told the user so: 40 typed for "40 lb" saved 40 oz.
 *
 * Heuristic:
 *  - Only Product Weight / Total Weight thresholds (greater / less than, between).
 *  - A value is a candidate when it is above 0 and at most MAX_POUNDS_TYPED (150), since a
 *    pounds threshold for parcels never exceeds that, and it is not plainly ounces: a whole
 *    number of pounds already converted (16, 32, 48 ...) or just under one (15.99).
 *  - Then the client's own data decides, from the items the condition tests (product weights for
 *    Product Weight, recent order weights for Total Weight). A threshold is meant to split them:
 *    when the value as saved puts 95% or more of the items on one side but read as pounds it
 *    would split them, the verdict is 'likely'. When the saved value splits them and the
 *    pounds reading would not, ounces fit and the condition is not listed. Anything else
 *    (both split, neither splits, or fewer than MIN_WEIGHT_SAMPLE weighed items) is 'review'.
 */
export function weightUnitCheck(cond: WeightCondition, sampleOz: readonly number[]): WeightCheck | null {
  if (!isWeightChargeIf(cond.field) || !WEIGHT_COMPARATORS.has(cond.comparator)) return null;
  const raw: readonly unknown[] = Array.isArray(cond.value) ? cond.value : [cond.value];
  const valuesOz = raw.map(numberOf).filter((n): n is number => n !== null);
  if (valuesOz.length === 0) return null;
  if (!valuesOz.some((v) => v > 0 && v <= MAX_POUNDS_TYPED && !deliberateOunces(v))) return null;
  const sample = sampleOz.filter((w) => Number.isFinite(w) && w > 0);
  const shareOf = (value: unknown): number => {
    const condition = { field: cond.field, comparator: cond.comparator, value };
    const hits = sample.filter((w) =>
      evaluateConditions([condition] as never, { [cond.field]: w }, 'All'),
    ).length;
    return hits / sample.length;
  };
  if (sample.length < MIN_WEIGHT_SAMPLE)
    return {
      verdict: 'review',
      reason: `Small threshold, and only ${sample.length} weighed item(s) to compare it with.`,
      valuesOz,
      savedShare: null,
      poundsShare: null,
      sample: sample.length,
    };
  const savedShare = shareOf(cond.value);
  const asPounds = Array.isArray(cond.value)
    ? cond.value.map((v) => {
        const n = numberOf(v);
        return n === null ? v : n * OZ_PER_LB;
      })
    : (numberOf(cond.value) ?? 0) * OZ_PER_LB;
  const poundsShare = shareOf(asPounds);
  const oneSided = (share: number) => share <= ONE_SIDED_SHARE || share >= 1 - ONE_SIDED_SHARE;
  if (!oneSided(savedShare) && oneSided(poundsShare)) return null;
  const compare = `As saved it matches ${pct(savedShare)} of ${sample.length} weighed items; read as pounds it would match ${pct(poundsShare)}.`;
  return oneSided(savedShare) && !oneSided(poundsShare)
    ? {
        verdict: 'likely',
        reason: `${compare} The saved value barely splits this client's items; the pounds reading does.`,
        valuesOz,
        savedShare,
        poundsShare,
        sample: sample.length,
      }
    : {
        verdict: 'review',
        reason: `Small threshold. ${compare}`,
        valuesOz,
        savedShare,
        poundsShare,
        sample: sample.length,
      };
}

/* ---------------- loading one schema ---------------- */

export interface AuditFeeRef {
  readonly contractId: string;
  readonly contract: string;
  readonly client: string;
  readonly feeId: string;
  readonly fee: string;
}

export interface TierFinding extends AuditFeeRef, TierCheck {
  readonly pricingMode: string;
}

export interface FamilyFinding {
  readonly contractId: string;
  readonly contract: string;
  readonly client: string;
  readonly field: string;
  readonly label: string;
  readonly fees: readonly string[];
  readonly warnings: readonly string[];
}

export interface WeightFinding extends AuditFeeRef, WeightCheck {
  readonly condition: string;
  readonly field: string;
}

export interface RateCardAudit {
  readonly contracts: number;
  readonly fees: number;
  readonly tiers: readonly TierFinding[];
  readonly families: readonly FamilyFinding[];
  readonly weights: readonly WeightFinding[];
}

/** Recent orders sampled for Total Weight (most recent first). */
const ORDER_SAMPLE = 2_000;

async function weightSample(db: AppDb, clientId: string, field: string): Promise<number[]> {
  const rows =
    field === 'caseWeight'
      ? await dbAll<{ w: number }>(
          db,
          sql`SELECT case_weight_lb * 16 AS w FROM receipts WHERE client_id = ${clientId} AND case_weight_lb > 0 AND cancelled_at IS NULL AND type IN ('Purchase Order','Product Receive') ORDER BY received_at DESC LIMIT ${ORDER_SAMPLE}`,
        )
      : field === 'productWeight'
        ? await dbAll<{ w: number }>(
            db,
            sql`SELECT weight_oz AS w FROM products WHERE client_id = ${clientId} AND weight_oz > 0`,
          )
        : await dbAll<{ w: number }>(
            db,
            sql`SELECT total_weight_oz AS w FROM shipment_orders WHERE client_id = ${clientId} AND total_weight_oz > 0
              ORDER BY order_date DESC LIMIT ${ORDER_SAMPLE}`,
          );
  return rows.map((r) => Number(r.w));
}

/** Audits every rate card in `db`'s schema. SELECTs only; see auditRateCardsReadOnly. */
export async function auditRateCards(db: AppDb): Promise<RateCardAudit> {
  const contracts = await db
    .select({
      id: s.billingContracts.id,
      name: s.billingContracts.name,
      clientId: s.billingContracts.clientId,
      client: s.clients.name,
    })
    .from(s.billingContracts)
    .leftJoin(s.clients, eq(s.clients.id, s.billingContracts.clientId))
    .orderBy(asc(s.clients.name), asc(s.billingContracts.name), asc(s.billingContracts.id));
  const fees = await db
    .select()
    .from(s.billingFees)
    .orderBy(asc(s.billingFees.createdAt), asc(s.billingFees.id));
  const tierRows = await db.select().from(s.billingFeeTiers);
  const tiersByFee = new Map<string, (typeof tierRows)[number][]>();
  for (const t of tierRows) tiersByFee.set(t.feeId, [...(tiersByFee.get(t.feeId) ?? []), t]);
  const samples = new Map<string, Promise<number[]>>();
  const sampleFor = (clientId: string, field: string): Promise<number[]> => {
    const key = `${clientId}|${field}`;
    let pending = samples.get(key);
    if (!pending) {
      pending = weightSample(db, clientId, field);
      samples.set(key, pending);
    }
    return pending;
  };

  const tiers: TierFinding[] = [];
  const families: FamilyFinding[] = [];
  const weights: WeightFinding[] = [];
  for (const contract of contracts) {
    const client = contract.client ?? contract.clientId;
    const own = fees.filter((x) => x.contractId === contract.id);
    const coverage: CoverageFee[] = [];
    for (const fee of own) {
      const ref: AuditFeeRef = {
        contractId: contract.id,
        contract: contract.name,
        client,
        feeId: fee.id,
        fee: fee.name,
      };
      const { pricingMode, conditions } = splitOneTime(fee.conditions);
      coverage.push({
        name: fee.name,
        operationType: fee.operationType,
        calculationType: fee.calculationType,
        feeBy: fee.feeBy,
        chargeBy: fee.chargeBy,
        vasTypeId: fee.vasTypeId,
        conditions,
      });
      // Only the ranged modes read tiers as ranges; split month storage bills its two rates.
      const ranged = pricingMode === 'graduated' || pricingMode === 'tierBase';
      const saved = tiersByFee.get(fee.id) ?? [];
      if (ranged && fee.calculationType !== 'Split Month Storage' && saved.length) {
        const check = tierCheck(saved);
        if (check) tiers.push({ ...ref, pricingMode, ...check });
      }
      for (const c of conditions) {
        if (!isWeightChargeIf(c.field)) continue;
        const check = weightUnitCheck(c, await sampleFor(contract.clientId, c.field));
        if (check) weights.push({ ...ref, condition: conditionText(c), field: c.field, ...check });
      }
    }
    for (const family of coverageFamilies(coverage))
      if (family.warnings.length)
        families.push({ contractId: contract.id, contract: contract.name, client, ...family });
  }
  return { contracts: contracts.length, fees: fees.length, tiers, families, weights };
}

/**
 * auditRateCards inside a READ ONLY transaction: any write (there are none) fails instead of
 * landing. Works on a tenant handle too (the tenant search_path is set first, then this).
 */
export async function auditRateCardsReadOnly(db: AppDb): Promise<RateCardAudit> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    return await auditRateCards(tx as unknown as AppDb);
  });
}
