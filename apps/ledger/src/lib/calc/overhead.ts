/**
 * Overhead (docs/integration/OVERHEAD.md 4): the company cost categories by month, and what a
 * recurring bill comes to in a month. Pure, unit tested; amounts in whole cents.
 */
import { addMonths } from '@/lib/calc/close';
import { divRound, ZERO, type Cents } from '@/lib/money';
import type { CadenceRule } from './recurring';

/** The words for each company cost category, in the order the report lists them. */
export const OVERHEAD_CATEGORY_WORDS: Readonly<Record<string, string>> = {
  rent: 'Rent',
  utilities: 'Utilities',
  equipment: 'Equipment',
  salaried_staff: 'Salaried staff',
  insurance: 'Insurance',
  other: 'Other',
};

/** How many months the report shows: the last 12 full months and the month it runs through. */
export const OVERHEAD_MONTHS = 13;

/** How many full months the average covers. */
export const AVERAGE_MONTHS = 3;

/** The months of the report, newest first, ending at `through` (YYYY-MM). */
export function overheadMonths(through: string, count = OVERHEAD_MONTHS): string[] {
  return Array.from({ length: count }, (_, index) => addMonths(through, -index));
}

/**
 * The months the average covers: the newest `AVERAGE_MONTHS` months of the report that have ended
 * (before `currentMonth`), so a month still running never pulls the average down.
 */
export function averageMonths(months: readonly string[], currentMonth: string): string[] {
  return months.filter((month) => month < currentMonth).slice(0, AVERAGE_MONTHS);
}

export interface OverheadAmount {
  readonly key: string;
  readonly month: string;
  readonly cents: Cents;
}

export interface OverheadRow {
  readonly key: string;
  readonly byMonth: readonly Cents[];
  readonly totalCents: Cents;
  readonly averageCents: Cents;
}

/**
 * One row per key (category or account) with a cell per month (in the order of `months`), the
 * total across those months and the average of `average` months (rounded half away from zero).
 * Keys with no amount still get a row when listed in `keys`.
 */
export function overheadRows(
  keys: readonly string[],
  months: readonly string[],
  average: readonly string[],
  amounts: readonly OverheadAmount[],
): OverheadRow[] {
  const cell = new Map<string, Cents>();
  for (const amount of amounts) {
    const at = `${amount.key}|${amount.month}`;
    cell.set(at, (cell.get(at) ?? ZERO) + amount.cents);
  }
  return keys.map((key) => {
    const byMonth = months.map((month) => cell.get(`${key}|${month}`) ?? ZERO);
    const totalCents = byMonth.reduce((sum, cents) => sum + cents, ZERO);
    const averageSum = average.reduce((sum, month) => sum + (cell.get(`${key}|${month}`) ?? ZERO), ZERO);
    const averageCents = average.length === 0 ? ZERO : divRound(averageSum, BigInt(average.length));
    return { key, byMonth, totalCents, averageCents };
  });
}

/** The column totals of some rows: one per month, the grand total and the average. */
export function overheadTotals(rows: readonly OverheadRow[], monthCount: number): OverheadRow {
  const byMonth = Array.from({ length: monthCount }, (_, index) =>
    rows.reduce((sum, row) => sum + (row.byMonth[index] ?? ZERO), ZERO),
  );
  return {
    key: 'total',
    byMonth,
    totalCents: rows.reduce((sum, row) => sum + row.totalCents, ZERO),
    averageCents: rows.reduce((sum, row) => sum + row.averageCents, ZERO),
  };
}

/**
 * What one run of a recurring bill comes to in a month: weekly runs 52 times a year (so 52 / 12
 * of a run), monthly once, quarterly a third of a run. Rounded half away from zero.
 */
export function monthlyCents(rule: Pick<CadenceRule, 'cadence'>, perRunCents: Cents): Cents {
  if (rule.cadence === 'weekly') return divRound(perRunCents * BigInt(52), BigInt(12));
  if (rule.cadence === 'quarterly') return divRound(perRunCents, BigInt(3));
  return perRunCents;
}

/**
 * A recurring bill run for a month in which Pulse's own repeating costs already counted a cost of
 * the same company category (F-130): the run is still made as a draft, so the books stay whole,
 * and the draft carries this flag so a person decides which one counts before it is approved.
 */
export interface PulseRepeatFlag {
  /** `YYYY-MM`. */
  readonly month: string;
  /** The bill's company categories Pulse already counted that month, in report order. */
  readonly categories: readonly string[];
  /** What Pulse counted for them that month, whole cents as decimal text. */
  readonly pulseCents: string;
}

/**
 * The flag for a run in `month` whose lines go to `categories`, from what Pulse's repeating costs
 * counted (`counted`, keyed `YYYY-MM:category`). Null when Pulse counted none of them that month.
 */
export function pulseRepeatFlag(
  month: string,
  categories: readonly string[],
  counted: ReadonlyMap<string, { readonly amountCents: string }>,
): PulseRepeatFlag | null {
  const order = Object.keys(OVERHEAD_CATEGORY_WORDS);
  const found = [...new Set(categories)]
    .filter((category) => counted.has(`${month}:${category}`))
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  if (found.length === 0) return null;
  const cents = found.reduce(
    (sum, category) => sum + BigInt(counted.get(`${month}:${category}`)!.amountCents),
    ZERO,
  );
  return { month, categories: found, pulseCents: cents.toString() };
}
