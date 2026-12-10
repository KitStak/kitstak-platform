/**
 * Case weight at receive (F-25). PURE.
 *
 * The receive drawer shows the weight of one received pack (a case), prefilled from the product's
 * pack type, and the receipt keeps it. The receiving fee's "Product Weight" condition reads the
 * product's weight (products.weight_oz), so the band shown here is worked out from that weight:
 * for a pack of one unit the case weight is the product weight.
 */

export const MAX_CASE_WEIGHT_LB = 10_000;

const LB_PER: Readonly<Record<string, number>> = {
  Pound: 1,
  Ounce: 1 / 16,
  Kilogram: 2.204_622_6,
  Gram: 0.002_204_622_6,
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A weight in its unit as pounds, or null when there is none (0 or less). */
export function toPounds(weight: number | null | undefined, unit: string | null | undefined): number | null {
  if (weight === null || weight === undefined || !Number.isFinite(weight) || weight <= 0) return null;
  return round2(weight * (LB_PER[unit ?? 'Pound'] ?? 1));
}

/** Pounds back to a pack type's own weight unit (for saving a weight typed at receive). */
export function fromPounds(lb: number, unit: string | null | undefined): number {
  return Math.round((lb / (LB_PER[unit ?? 'Pound'] ?? 1)) * 10_000) / 10_000;
}

/**
 * The receiving fee weight band of a weight, from the rate card's weight breaks (pounds): "Over 40 lb",
 * "Over 40 lb up to 70 lb", "40 lb or under". Null when the rate card has no weight break; "No weight"
 * when the weight is unknown.
 */
export function weightBand(weightLb: number | null, breaksLb: readonly number[]): string | null {
  const breaks = [...new Set(breaksLb.filter((b) => Number.isFinite(b) && b > 0))].sort((a, b) => a - b);
  if (breaks.length === 0) return null;
  if (weightLb === null) return 'No weight';
  const below = breaks.filter((b) => weightLb > b);
  if (below.length === 0) return `${breaks[0]} lb or under`;
  const lo = below[below.length - 1] as number;
  const hi = breaks.find((b) => b > lo && weightLb <= b);
  return hi === undefined ? `Over ${lo} lb` : `Over ${lo} lb up to ${hi} lb`;
}

/**
 * What the receive drawer says under the case weight (F-25), or null when the client's rate card
 * has no receiving weight break. `productWeightLb` is the weight the receiving fee reads.
 */
export function receivingFeeBandText(input: {
  readonly caseWeightLb: number | null;
  readonly productWeightLb: number | null;
  readonly uomQuantity: number;
  readonly breaksLb: readonly number[];
}): string | null {
  // A pack of one unit: the weight typed here becomes the product weight when it has none.
  const billed = input.productWeightLb ?? (input.uomQuantity === 1 ? input.caseWeightLb : null);
  const band = weightBand(billed, input.breaksLb);
  if (band === null) return null;
  if (billed === null) return 'Receiving fee: the product has no weight, so weight based fees do not apply';
  if (input.uomQuantity === 1) return `Receiving fee band: ${band}`;
  return `Receiving fee band: ${band}, by the product weight of ${billed} lb`;
}
