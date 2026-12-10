/**
 * Pure helpers behind the Phase 10 reports (docs/ledger/SPEC.md 4.13): cents as CSV text, the
 * Monday of a week, a running balance, and the sales tax and cash rollups. No database.
 */
import { addDays, weekdayOf } from '@/lib/dates';

const HUNDRED = BigInt(100);
const ZERO = BigInt(0);

/** Whole cents as plain dollars for a CSV cell: `1234.50`, `-0.05`. Zero reads blank when `blankZero`. */
export function centsCsv(cents: bigint | string, blankZero = false): string {
  const value = typeof cents === 'bigint' ? cents : BigInt(cents);
  if (blankZero && value === ZERO) return '';
  const negative = value < ZERO;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${(abs / HUNDRED).toString()}.${(abs % HUNDRED).toString().padStart(2, '0')}`;
}

/** The Monday on or before an ISO date (weeks run Monday to Sunday). */
export function weekStart(iso: string): string {
  const weekday = weekdayOf(iso);
  const back = weekday === 0 ? 6 : weekday - 1;
  return addDays(iso, -back);
}

/** Every Monday from the week of `from` through the week of `to`, oldest first. */
export function weeksBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let week = weekStart(from); week <= to; week = addDays(week, 7)) out.push(week);
  return out;
}

export interface SignedLine {
  readonly debitCents: bigint;
  readonly creditCents: bigint;
}

/** Running balance down a list of lines, starting from `opening`, on the debit side (debit adds). */
export function runningBalances(opening: bigint, lines: readonly SignedLine[]): bigint[] {
  let balance = opening;
  return lines.map((line) => {
    balance += line.debitCents - line.creditCents;
    return balance;
  });
}

export interface CashMovement {
  readonly date: string;
  readonly inCents: bigint;
  readonly outCents: bigint;
}

export interface CashWeek {
  readonly weekOf: string;
  readonly inCents: bigint;
  readonly outCents: bigint;
  readonly netCents: bigint;
}

/** Money in and out per week from `from` through `to`, a row for every week even when nothing moved. */
export function cashByWeek(from: string, to: string, movements: readonly CashMovement[]): CashWeek[] {
  const byWeek = new Map<string, { in: bigint; out: bigint }>();
  for (const week of weeksBetween(from, to)) byWeek.set(week, { in: ZERO, out: ZERO });
  for (const movement of movements) {
    if (movement.date < from || movement.date > to) continue;
    const bucket = byWeek.get(weekStart(movement.date));
    if (!bucket) continue;
    bucket.in += movement.inCents;
    bucket.out += movement.outCents;
  }
  return [...byWeek.entries()].map(([weekOf, sums]) => ({
    weekOf,
    inCents: sums.in,
    outCents: sums.out,
    netCents: sums.in - sums.out,
  }));
}

export interface TaxMovement {
  readonly rateId: string;
  readonly month: string;
  /** Credits less debits on the rate's liability account: tax charged less tax taken back. */
  readonly collectedCents: bigint;
  /** Credits less debits on revenue lines that carried the rate: what the tax was charged on. */
  readonly taxableCents: bigint;
}

export interface TaxRow {
  readonly rateId: string;
  readonly months: ReadonlyMap<string, { readonly collectedCents: bigint; readonly taxableCents: bigint }>;
  readonly collectedCents: bigint;
  readonly taxableCents: bigint;
}

/** Sales tax by rate, each with its months and a year total. Rates with nothing in the range are left out. */
export function taxByRate(movements: readonly TaxMovement[]): TaxRow[] {
  const rates = new Map<string, Map<string, { collectedCents: bigint; taxableCents: bigint }>>();
  for (const movement of movements) {
    const months =
      rates.get(movement.rateId) ?? new Map<string, { collectedCents: bigint; taxableCents: bigint }>();
    const cell = months.get(movement.month) ?? { collectedCents: ZERO, taxableCents: ZERO };
    months.set(movement.month, {
      collectedCents: cell.collectedCents + movement.collectedCents,
      taxableCents: cell.taxableCents + movement.taxableCents,
    });
    rates.set(movement.rateId, months);
  }
  return [...rates.entries()]
    .map(([rateId, months]) => {
      let collected = ZERO;
      let taxable = ZERO;
      for (const cell of months.values()) {
        collected += cell.collectedCents;
        taxable += cell.taxableCents;
      }
      return { rateId, months, collectedCents: collected, taxableCents: taxable };
    })
    .filter((row) => row.collectedCents !== ZERO || row.taxableCents !== ZERO);
}

/** The 1099 line: a vendor paid this much or more in a calendar year gets a form (600.00). */
export const FORM_1099_THRESHOLD_CENTS = BigInt(60000);

export function needs1099(paidCents: bigint): boolean {
  return paidCents >= FORM_1099_THRESHOLD_CENTS;
}
