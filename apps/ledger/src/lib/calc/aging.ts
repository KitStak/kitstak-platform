/**
 * Aging of money owed to you (docs/ledger/SPEC.md 4.6.1), as pure functions over plain rows.
 *
 * For an as of date A, an invoice counts when it was sent on or before A (its issue date) and is
 * not void. Its balance as of A is the total minus everything dated on or before A that took money
 * off it: payment and credit note applications, write offs. Days past due is A minus the due date
 * in whole days. Open credit notes and unapplied payments are a separate Credits column, never in a
 * bucket. Amounts in dispute stay in their bucket and also show in an In dispute column.
 *
 * Rows are dated the way the books are: every application, write off and refund posts on the date
 * stored here (a removed application or a reversed write off is reversed on its own date and is
 * left out), so the buckets minus the credit notes equal the AR account as of any date.
 */
import { daysBetween } from '@/lib/dates';
import type { Cents } from '@/lib/money';

const ZERO = BigInt(0);

export const AGING_BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'over90'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export const AGING_BUCKET_LABELS: Readonly<Record<AgingBucket, string>> = {
  current: 'Current',
  d1_30: '1 to 30',
  d31_60: '31 to 60',
  d61_90: '61 to 90',
  over90: 'Over 90',
};

/** The bucket for a number of days past due: 0 or less is Current, then 1 to 30, 31 to 60, 61 to 90, 91 or more. */
export function bucketFor(daysPastDue: number): AgingBucket {
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return 'd1_30';
  if (daysPastDue <= 60) return 'd31_60';
  if (daysPastDue <= 90) return 'd61_90';
  return 'over90';
}

/** Something dated that took money off a document (an application, a write off, a refund). */
export interface DatedAmount {
  readonly date: string;
  readonly cents: Cents;
}

export interface DisputeSpan {
  readonly openedOn: string;
  /** The day it was resolved, or null while open. */
  readonly resolvedOn: string | null;
  readonly cents: Cents;
}

export interface AgingInvoice {
  readonly id: string;
  readonly number: string | null;
  readonly customerId: string;
  readonly issueDate: string;
  /** Null reads as due on the issue date. */
  readonly dueDate: string | null;
  readonly totalCents: Cents;
  readonly reductions: readonly DatedAmount[];
  readonly disputes?: readonly DisputeSpan[];
}

/** A credit that is not in a bucket: an open credit note or an unapplied payment. */
export interface AgingCredit {
  readonly id: string;
  readonly kind: 'credit_note' | 'payment';
  readonly number: string | null;
  readonly customerId: string;
  /** The issue date of a credit note, the received date of a payment. */
  readonly date: string;
  readonly amountCents: Cents;
  readonly reductions: readonly DatedAmount[];
}

const sumUpTo = (rows: readonly DatedAmount[], asOf: string): Cents =>
  rows.reduce((sum, row) => (row.date <= asOf ? sum + row.cents : sum), ZERO);

/** An invoice's balance as of a date: 0 before it was sent. */
export function invoiceBalanceAsOf(invoice: AgingInvoice, asOf: string): Cents {
  if (invoice.issueDate > asOf) return ZERO;
  return invoice.totalCents - sumUpTo(invoice.reductions, asOf);
}

/** What was left of a credit as of a date: 0 before its date. */
export function creditLeftAsOf(credit: AgingCredit, asOf: string): Cents {
  if (credit.date > asOf) return ZERO;
  return credit.amountCents - sumUpTo(credit.reductions, asOf);
}

/** The disputed amount still open as of a date, never more than the balance. */
export function disputedAsOf(
  invoice: AgingInvoice,
  asOf: string,
  balance: Cents = invoiceBalanceAsOf(invoice, asOf),
): Cents {
  const open = (invoice.disputes ?? []).reduce(
    (sum, span) =>
      span.openedOn <= asOf && (span.resolvedOn === null || span.resolvedOn > asOf) ? sum + span.cents : sum,
    ZERO,
  );
  if (open <= ZERO || balance <= ZERO) return ZERO;
  return open > balance ? balance : open;
}

/** Whole days past due as of a date (date subtraction). */
export function daysPastDueAsOf(invoice: Pick<AgingInvoice, 'issueDate' | 'dueDate'>, asOf: string): number {
  return daysBetween(invoice.dueDate ?? invoice.issueDate, asOf);
}

export type BucketTotals = Readonly<Record<AgingBucket, Cents>>;

export interface AgedInvoice {
  readonly id: string;
  readonly number: string | null;
  readonly customerId: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly daysPastDue: number;
  readonly bucket: AgingBucket;
  readonly balanceCents: Cents;
  readonly disputedCents: Cents;
}

export interface AgedCredit {
  readonly id: string;
  readonly kind: 'credit_note' | 'payment';
  readonly number: string | null;
  readonly customerId: string;
  readonly date: string;
  readonly leftCents: Cents;
}

export interface AgingCustomerRow {
  readonly customerId: string;
  readonly buckets: BucketTotals;
  readonly inDisputeCents: Cents;
  /** Open credit notes plus unapplied payments, shown as a positive amount. */
  readonly creditsCents: Cents;
  /** The buckets minus the credits: what the customer owes, net. */
  readonly totalCents: Cents;
  /** Sum of the buckets only. */
  readonly openCents: Cents;
  readonly pastDueCents: Cents;
  readonly oldestDaysPastDue: number | null;
  readonly invoices: readonly AgedInvoice[];
  readonly credits: readonly AgedCredit[];
}

export interface AgingResult {
  readonly asOf: string;
  readonly customers: readonly AgingCustomerRow[];
  readonly totals: BucketTotals;
  readonly inDisputeCents: Cents;
  readonly creditsCents: Cents;
  /** Of the credits, the open credit notes (these sit in the AR account). */
  readonly creditNoteCents: Cents;
  /** Of the credits, the unapplied payments (these sit in Customer credits). */
  readonly unappliedCents: Cents;
  readonly openCents: Cents;
  readonly pastDueCents: Cents;
  readonly totalCents: Cents;
}

const emptyBuckets = (): Record<AgingBucket, Cents> => ({
  current: ZERO,
  d1_30: ZERO,
  d31_60: ZERO,
  d61_90: ZERO,
  over90: ZERO,
});

/**
 * Ages every invoice and credit as of a date, by customer and in total. Customers are sorted worst
 * first (most past due, then most open). Rows with nothing open and no credit are left out.
 */
export function ageReceivables(
  invoices: readonly AgingInvoice[],
  credits: readonly AgingCredit[],
  asOf: string,
): AgingResult {
  const byCustomer = new Map<
    string,
    {
      buckets: Record<AgingBucket, Cents>;
      dispute: Cents;
      credits: Cents;
      invoices: AgedInvoice[];
      creditRows: AgedCredit[];
    }
  >();
  const slot = (customerId: string) => {
    let found = byCustomer.get(customerId);
    if (!found) {
      found = { buckets: emptyBuckets(), dispute: ZERO, credits: ZERO, invoices: [], creditRows: [] };
      byCustomer.set(customerId, found);
    }
    return found;
  };
  const totals = emptyBuckets();
  let inDispute = ZERO;
  let creditNotes = ZERO;
  let unapplied = ZERO;

  for (const invoice of invoices) {
    const balance = invoiceBalanceAsOf(invoice, asOf);
    if (balance === ZERO) continue;
    const days = daysPastDueAsOf(invoice, asOf);
    const bucket = bucketFor(days);
    const disputed = disputedAsOf(invoice, asOf, balance);
    const row = slot(invoice.customerId);
    row.buckets[bucket] += balance;
    row.dispute += disputed;
    totals[bucket] += balance;
    inDispute += disputed;
    row.invoices.push({
      id: invoice.id,
      number: invoice.number,
      customerId: invoice.customerId,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      daysPastDue: days,
      bucket,
      balanceCents: balance,
      disputedCents: disputed,
    });
  }
  for (const credit of credits) {
    const left = creditLeftAsOf(credit, asOf);
    if (left === ZERO) continue;
    const row = slot(credit.customerId);
    row.credits += left;
    if (credit.kind === 'credit_note') creditNotes += left;
    else unapplied += left;
    row.creditRows.push({
      id: credit.id,
      kind: credit.kind,
      number: credit.number,
      customerId: credit.customerId,
      date: credit.date,
      leftCents: left,
    });
  }

  const customers = [...byCustomer.entries()].map(([customerId, row]): AgingCustomerRow => {
    const open = AGING_BUCKETS.reduce((sum, bucket) => sum + row.buckets[bucket], ZERO);
    const pastDue = open - row.buckets.current;
    const late = row.invoices.filter((invoice) => invoice.daysPastDue > 0 && invoice.balanceCents > ZERO);
    return {
      customerId,
      buckets: row.buckets,
      inDisputeCents: row.dispute,
      creditsCents: row.credits,
      totalCents: open - row.credits,
      openCents: open,
      pastDueCents: pastDue,
      oldestDaysPastDue: late.length > 0 ? Math.max(...late.map((invoice) => invoice.daysPastDue)) : null,
      invoices: row.invoices.sort(
        (a, b) =>
          b.daysPastDue - a.daysPastDue ||
          (a.number ?? '').localeCompare(b.number ?? '', 'en', { numeric: true }),
      ),
      credits: row.creditRows,
    };
  });
  customers.sort((a, b) =>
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
  const creditsTotal = creditNotes + unapplied;
  return {
    asOf,
    customers,
    totals,
    inDisputeCents: inDispute,
    creditsCents: creditsTotal,
    creditNoteCents: creditNotes,
    unappliedCents: unapplied,
    openCents: open,
    pastDueCents: open - totals.current,
    totalCents: open - creditsTotal,
  };
}
