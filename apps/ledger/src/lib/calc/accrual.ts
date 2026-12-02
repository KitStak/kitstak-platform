/**
 * Work done, not billed yet (docs/ledger/SPEC.md 4.10). For each customer (or job) the gap is
 * earned minus billed through the last day of the month. Only positive gaps are booked: work done
 * ahead of billing. A negative gap (billed ahead of the work) is listed for a person to look at and
 * never booked. The accrual is dated the month end and reverses on the first day of the next month,
 * so each month's accrual is the full gap at that month end and nothing piles up. Pure.
 *
 * Example: Apex Threads earned $12,500.00 and was billed $9,000.00 through October 31. The accrual
 * books 350000 cents on 2026-10-31 and reverses on 2026-11-01.
 */
import type { Cents } from '@/lib/money';

const ZERO = BigInt(0);

export interface AccrualRowInput {
  readonly customerId: string | null;
  readonly pulseJobId?: string | null;
  readonly label: string;
  readonly earnedCents: Cents;
  readonly billedCents: Cents;
}

export interface AccrualLine extends AccrualRowInput {
  readonly gapCents: Cents;
  /** True when this row's gap is part of the booked total. */
  readonly booked: boolean;
}

export interface AccrualPlan {
  readonly lines: readonly AccrualLine[];
  /** The sum of the positive gaps: what the entry books. */
  readonly totalCents: Cents;
  /** Rows billed ahead of the work (negative gaps), for a person to look at. */
  readonly billedAhead: readonly AccrualLine[];
  readonly billedAheadCents: Cents;
}

export function planAccrual(rows: readonly AccrualRowInput[]): AccrualPlan {
  const lines = rows.map((row): AccrualLine => {
    const gapCents = row.earnedCents - row.billedCents;
    return { ...row, gapCents, booked: gapCents > ZERO };
  });
  const totalCents = lines.reduce((sum, line) => (line.booked ? sum + line.gapCents : sum), ZERO);
  const billedAhead = lines.filter((line) => line.gapCents < ZERO);
  const billedAheadCents = billedAhead.reduce((sum, line) => sum - line.gapCents, ZERO);
  return { lines, totalCents, billedAhead, billedAheadCents };
}

/** The last day of a month `YYYY-MM` (or of the month of a date). */
export function monthEnd(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return `${month.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}

/** The day the accrual reverses: the first day of the next month. */
export function reversalDate(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return index === 12 ? `${year + 1}-01-01` : `${year}-${String(index + 1).padStart(2, '0')}-01`;
}
