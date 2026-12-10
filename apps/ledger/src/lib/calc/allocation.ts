/**
 * The suggested split of a payment (docs/ledger/SPEC.md 4.6.5): oldest due date first, then lowest
 * number, skipping disputed amounts until every undisputed balance is covered. What is left is
 * unapplied and becomes a customer credit. Pure, so the apply grid and the server agree.
 */
import type { Cents } from '@/lib/money';

const ZERO = BigInt(0);

export interface AllocationInvoice {
  readonly id: string;
  readonly number: string | null;
  readonly dueDate: string | null;
  readonly balanceCents: Cents;
  /** The open disputed amount on it (never more than the balance). */
  readonly disputedCents: Cents;
}

export interface Allocation {
  readonly applications: readonly { readonly invoiceId: string; readonly amountCents: Cents }[];
  readonly unappliedCents: Cents;
}

const min = (a: Cents, b: Cents): Cents => (a < b ? a : b);

/** Oldest due date first (no due date last), then the lowest number in natural order. */
export function allocationOrder<T extends Pick<AllocationInvoice, 'dueDate' | 'number'>>(
  invoices: readonly T[],
): T[] {
  return [...invoices].sort((a, b) => {
    const dueA = a.dueDate ?? '9999-12-31';
    const dueB = b.dueDate ?? '9999-12-31';
    if (dueA !== dueB) return dueA < dueB ? -1 : 1;
    return (a.number ?? '').localeCompare(b.number ?? '', 'en', { numeric: true });
  });
}

export function suggestAllocation(amountCents: Cents, invoices: readonly AllocationInvoice[]): Allocation {
  let left = amountCents > ZERO ? amountCents : ZERO;
  const ordered = allocationOrder(invoices.filter((invoice) => invoice.balanceCents > ZERO));
  const applied = new Map<string, Cents>();
  // First pass: the undisputed part of each invoice, in order.
  for (const invoice of ordered) {
    if (left === ZERO) break;
    const disputed = min(invoice.disputedCents > ZERO ? invoice.disputedCents : ZERO, invoice.balanceCents);
    const take = min(left, invoice.balanceCents - disputed);
    if (take > ZERO) {
      applied.set(invoice.id, take);
      left -= take;
    }
  }
  // Second pass: only once every undisputed balance is covered, the disputed amounts.
  for (const invoice of ordered) {
    if (left === ZERO) break;
    const already = applied.get(invoice.id) ?? ZERO;
    const take = min(left, invoice.balanceCents - already);
    if (take > ZERO) {
      applied.set(invoice.id, already + take);
      left -= take;
    }
  }
  return {
    applications: ordered
      .filter((invoice) => applied.has(invoice.id))
      .map((invoice) => ({ invoiceId: invoice.id, amountCents: applied.get(invoice.id)! })),
    unappliedCents: left,
  };
}

/** Checks a typed split: each line above zero and at most its balance, the sum at most the payment. A plain sentence, or null. */
export function allocationProblem(
  amountCents: Cents,
  applications: readonly { readonly invoiceId: string; readonly amountCents: Cents }[],
  balances: ReadonlyMap<string, Cents>,
): string | null {
  let sum = ZERO;
  const seen = new Set<string>();
  for (const app of applications) {
    if (seen.has(app.invoiceId)) return 'Each invoice is in the split once.';
    seen.add(app.invoiceId);
    if (app.amountCents <= ZERO) return 'Each amount in the split is above zero.';
    const balance = balances.get(app.invoiceId);
    if (balance === undefined) return 'One of those invoices is not open for this customer.';
    if (app.amountCents > balance) return 'An amount is more than what is left on its invoice.';
    sum += app.amountCents;
  }
  if (sum > amountCents) return 'The split adds up to more than the payment.';
  return null;
}
