/**
 * Aging of money you owe (docs/ledger/SPEC.md 4.13 "Bills to pay by age"), as pure functions, with the
 * same buckets and edges as money owed to you (`aging.ts`).
 *
 * For an as of date A, a bill counts when it was posted on or before A (its bill date) and is not
 * void. Its balance as of A is the total minus the payments and vendor credits applied on or before
 * A (a removed application is left out: its entry is reversed on its own date). Days past due is A
 * minus the due date. A vendor credit with something left is a separate Credits column, never in a
 * bucket, so the buckets minus the credits equal the Bills to pay account as of any date.
 */
import { AGING_BUCKETS, bucketFor, type AgingBucket, type DatedAmount } from './aging';
import { daysBetween } from '@/lib/dates';
import type { Cents } from '@/lib/money';

const ZERO = BigInt(0);

export interface ApBill {
  readonly id: string;
  readonly number: string | null;
  readonly vendorId: string;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly totalCents: Cents;
  readonly reductions: readonly DatedAmount[];
}

export interface ApCredit {
  readonly id: string;
  readonly number: string | null;
  readonly vendorId: string;
  readonly date: string;
  readonly totalCents: Cents;
  readonly reductions: readonly DatedAmount[];
}

export interface AgedBill {
  readonly id: string;
  readonly number: string | null;
  readonly vendorId: string;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly daysPastDue: number;
  readonly bucket: AgingBucket;
  readonly balanceCents: Cents;
}

export interface ApVendorRow {
  readonly vendorId: string;
  readonly buckets: Readonly<Record<AgingBucket, Cents>>;
  readonly creditsCents: Cents;
  readonly openCents: Cents;
  readonly pastDueCents: Cents;
  readonly totalCents: Cents;
  readonly bills: readonly AgedBill[];
  readonly credits: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly leftCents: Cents;
  }[];
}

export interface ApAgingResult {
  readonly asOf: string;
  readonly vendors: readonly ApVendorRow[];
  readonly totals: Readonly<Record<AgingBucket, Cents>>;
  readonly creditsCents: Cents;
  readonly openCents: Cents;
  readonly pastDueCents: Cents;
  /** The buckets minus the credits: equals the Bills to pay account as of the date. */
  readonly totalCents: Cents;
}

const sumUpTo = (rows: readonly DatedAmount[], asOf: string): Cents =>
  rows.reduce((sum, row) => (row.date <= asOf ? sum + row.cents : sum), ZERO);

export function billBalanceAsOf(
  bill: Pick<ApBill, 'billDate' | 'totalCents' | 'reductions'>,
  asOf: string,
): Cents {
  if (bill.billDate > asOf) return ZERO;
  return bill.totalCents - sumUpTo(bill.reductions, asOf);
}

export function vendorCreditLeftAsOf(
  credit: Pick<ApCredit, 'date' | 'totalCents' | 'reductions'>,
  asOf: string,
): Cents {
  if (credit.date > asOf) return ZERO;
  return credit.totalCents - sumUpTo(credit.reductions, asOf);
}

const empty = (): Record<AgingBucket, Cents> => ({
  current: ZERO,
  d1_30: ZERO,
  d31_60: ZERO,
  d61_90: ZERO,
  over90: ZERO,
});

/** Ages every bill and vendor credit as of a date, by vendor (most past due first) and in total. */
export function agePayables(
  bills: readonly ApBill[],
  credits: readonly ApCredit[],
  asOf: string,
): ApAgingResult {
  const rows = new Map<
    string,
    {
      buckets: Record<AgingBucket, Cents>;
      credits: Cents;
      bills: AgedBill[];
      creditRows: { id: string; number: string | null; leftCents: Cents }[];
    }
  >();
  const slot = (vendorId: string) => {
    let row = rows.get(vendorId);
    if (!row) {
      row = { buckets: empty(), credits: ZERO, bills: [], creditRows: [] };
      rows.set(vendorId, row);
    }
    return row;
  };
  const totals = empty();
  let creditsTotal = ZERO;
  for (const bill of bills) {
    const balance = billBalanceAsOf(bill, asOf);
    if (balance === ZERO) continue;
    const days = daysBetween(bill.dueDate ?? bill.billDate, asOf);
    const bucket = bucketFor(days);
    const row = slot(bill.vendorId);
    row.buckets[bucket] += balance;
    totals[bucket] += balance;
    row.bills.push({
      id: bill.id,
      number: bill.number,
      vendorId: bill.vendorId,
      billDate: bill.billDate,
      dueDate: bill.dueDate,
      daysPastDue: days,
      bucket,
      balanceCents: balance,
    });
  }
  for (const credit of credits) {
    const left = vendorCreditLeftAsOf(credit, asOf);
    if (left === ZERO) continue;
    const row = slot(credit.vendorId);
    row.credits += left;
    creditsTotal += left;
    row.creditRows.push({ id: credit.id, number: credit.number, leftCents: left });
  }
  const vendors = [...rows.entries()].map(([vendorId, row]): ApVendorRow => {
    const open = AGING_BUCKETS.reduce((sum, bucket) => sum + row.buckets[bucket], ZERO);
    return {
      vendorId,
      buckets: row.buckets,
      creditsCents: row.credits,
      openCents: open,
      pastDueCents: open - row.buckets.current,
      totalCents: open - row.credits,
      bills: row.bills.sort(
        (a, b) =>
          b.daysPastDue - a.daysPastDue ||
          (a.number ?? '').localeCompare(b.number ?? '', 'en', { numeric: true }),
      ),
      credits: row.creditRows,
    };
  });
  vendors.sort((a, b) =>
    b.pastDueCents > a.pastDueCents
      ? 1
      : b.pastDueCents < a.pastDueCents
        ? -1
        : b.openCents > a.openCents
          ? 1
          : b.openCents < a.openCents
            ? -1
            : 0,
  );
  const open = AGING_BUCKETS.reduce((sum, bucket) => sum + totals[bucket], ZERO);
  return {
    asOf,
    vendors,
    totals,
    creditsCents: creditsTotal,
    openCents: open,
    pastDueCents: open - totals.current,
    totalCents: open - creditsTotal,
  };
}
