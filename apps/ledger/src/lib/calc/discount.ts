/**
 * The invoice discount (docs/ledger/SPEC.md 4.5.4: "A discount is a negative line on the Credits and
 * discounts account"). Pure, shared by the editor (live totals) and the server (the stored lines).
 *
 * The discount comes off before tax, so it is split by tax rate: one negative line per rate group,
 * each carrying that group's rate, so the tax on it comes off too. A percent is taken from each
 * group's subtotal and rounded once per group, half away from zero. An amount is shared out by each
 * group's share of the subtotal; the last group takes what rounding leaves, so the lines add up to the
 * amount to the cent.
 *
 * A discount line is marked by its `source_ref` (`discount:percent:10`, `discount:amount:50.00`), so
 * the editor reads it back as the Discount row instead of as lines.
 */
import { centsToInput, divRound, toScaled, ZERO, type Cents } from '@/lib/money';

export type DiscountKind = 'percent' | 'amount';

export interface DiscountInput {
  readonly kind: DiscountKind;
  /** A percent like `10` or `2.5`, or an amount like `50.00`. */
  readonly value: string;
}

export interface DiscountBase {
  readonly amountCents: Cents;
  readonly taxRateId: string | null;
}

export interface DiscountLine {
  readonly taxRateId: string | null;
  /** Below zero: what comes off this rate group. */
  readonly amountCents: Cents;
  /** The line as typed: quantity -1 at this price. */
  readonly quantity: string;
  readonly unitPrice: string;
  readonly sourceRef: string;
}

export const DISCOUNT_REF_PREFIX = 'discount:';
const HUNDRED_PERCENT = BigInt(10_000);
const NUMBER = /^\d+(\.\d+)?$/;

/** The plain reason a discount cannot be used, or null. */
export function discountProblem(discount: DiscountInput, subtotalCents: Cents): string | null {
  const value = discount.value.trim();
  if (!NUMBER.test(value))
    return discount.kind === 'percent'
      ? 'Type the percent as a number, like 10.'
      : 'Type the amount as a number, like 50.00.';
  if (discount.kind === 'percent') {
    const hundredths = toScaled(value, 2);
    if (hundredths <= ZERO) return 'A discount is more than 0%.';
    if (hundredths > HUNDRED_PERCENT) return 'A discount is 100% at most.';
    return null;
  }
  const cents = toScaled(value, 2);
  if (cents <= ZERO) return 'A discount is more than $0.00.';
  if (subtotalCents <= ZERO) return 'Add lines before a discount.';
  if (cents > subtotalCents) return 'The discount is more than the subtotal.';
  return null;
}

/** The marker kept on each discount line, read back by `discountFromRef`. */
export function discountRef(discount: DiscountInput): string {
  const value =
    discount.kind === 'percent' ? discount.value.trim() : centsToInput(toScaled(discount.value, 2));
  return `${DISCOUNT_REF_PREFIX}${discount.kind}:${value}`;
}

/** The discount a stored line stands for, or null when the line is not a discount line. */
export function discountFromRef(sourceRef: string | null | undefined): DiscountInput | null {
  if (!sourceRef?.startsWith(DISCOUNT_REF_PREFIX)) return null;
  const [, kind, value] = sourceRef.split(':');
  if ((kind !== 'percent' && kind !== 'amount') || !value || !NUMBER.test(value)) return null;
  return { kind, value };
}

/** The words on the line and the PDF: "Discount (10%)", "Discount". */
export function discountWords(discount: DiscountInput): string {
  return discount.kind === 'percent' ? `Discount (${discount.value.trim()}%)` : 'Discount';
}

/** The negative lines for a discount over the given lines. Throws a RangeError for a discount `discountProblem` refuses. */
export function discountLines(base: readonly DiscountBase[], discount: DiscountInput): DiscountLine[] {
  const groups = new Map<string, { taxRateId: string | null; cents: Cents }>();
  for (const line of base) {
    const key = line.taxRateId ?? '';
    const group = groups.get(key) ?? { taxRateId: line.taxRateId, cents: ZERO };
    groups.set(key, { ...group, cents: group.cents + line.amountCents });
  }
  const live = [...groups.values()].filter((group) => group.cents > ZERO);
  const subtotal = live.reduce((sum, group) => sum + group.cents, ZERO);
  const problem = discountProblem(discount, subtotal);
  if (problem) throw new RangeError(problem);
  const ref = discountRef(discount);
  const off: Cents[] = [];
  if (discount.kind === 'percent') {
    const hundredths = toScaled(discount.value, 2);
    for (const group of live) off.push(divRound(group.cents * hundredths, HUNDRED_PERCENT));
  } else {
    const total = toScaled(discount.value, 2);
    let left = total;
    live.forEach((group, index) => {
      const share = index === live.length - 1 ? left : divRound(total * group.cents, subtotal);
      off.push(share);
      left -= share;
    });
  }
  return live
    .map((group, index) => ({ group, cents: off[index]! }))
    .filter((entry) => entry.cents > ZERO)
    .map(({ group, cents }) => ({
      taxRateId: group.taxRateId,
      amountCents: -cents,
      quantity: '-1',
      unitPrice: centsToInput(cents),
      sourceRef: ref,
    }));
}
