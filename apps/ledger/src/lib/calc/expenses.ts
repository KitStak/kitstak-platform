/**
 * The rules of expenses (docs/ledger/SPEC.md 3.3, 4.4, 4.8), as pure functions, so the server and the
 * screens agree and each rule is unit tested:
 *
 *   receiptNeeded       a receipt is needed to submit, unless the amount is under
 *                       `settings.receipt_required_above_cents` (default 2500, so $25.00 or more needs one).
 *   splitLeft           what is left to put on a line when one expense is split across categories.
 *   splitEvenly         an amount shared across n lines to the cent (the first lines take the extra cents).
 *   expenseApproveRefusal  with `settings.separate_approval` on and two or more people who can approve
 *                       expenses, nobody approves their own; with one approver the rule is off.
 *   expenseShown        the word a person reads for an expense's state.
 *   reimbursementTotal  the one bank payment that pays several approved reimbursements back.
 */
import { ZERO, type Cents } from '@/lib/money';
import type { ExpenseKind, ExpenseStatus } from '@/lib/ledger-enums';

/** The default receipt limit: an expense of $25.00 or more needs a receipt to be submitted. */
export const DEFAULT_RECEIPT_LIMIT_CENTS = BigInt(2500);

/** True when this amount needs at least one receipt before it can be submitted (4.8). */
export function receiptNeeded(amountCents: Cents, limitCents: Cents = DEFAULT_RECEIPT_LIMIT_CENTS): boolean {
  return amountCents >= limitCents;
}

/** The plain sentence about the receipt rule, for the form and the refusal. */
export function receiptRuleWords(limitCents: Cents, format: (cents: Cents) => string): string {
  if (limitCents <= ZERO) return 'Every expense needs a photo of its receipt.';
  return `A receipt is needed for ${format(limitCents)} or more.`;
}

/** What is left to put on lines: the expense amount less the lines typed so far (negative when they add up to more). */
export function splitLeft(amountCents: Cents, lineCents: readonly (Cents | null)[]): Cents {
  return lineCents.reduce<Cents>((left, cents) => left - (cents ?? ZERO), amountCents);
}

/** An amount shared across `parts` lines to the cent; the first lines take any extra cent. */
export function splitEvenly(amountCents: Cents, parts: number): Cents[] {
  if (!Number.isInteger(parts) || parts < 1) throw new Error('Split into one part or more.');
  const n = BigInt(parts);
  const negative = amountCents < ZERO;
  const whole = negative ? -amountCents : amountCents;
  const base = whole / n;
  const extra = whole % n;
  return Array.from({ length: parts }, (_, index) => {
    const share = base + (BigInt(index) < extra ? BigInt(1) : ZERO);
    return negative ? -share : share;
  });
}

export interface ExpenseApprovalFacts {
  /** `settings.separate_approval`. */
  readonly separateApproval: boolean;
  /** People in the workspace whose Ledger rights include `expense:approve`. */
  readonly approverCount: number;
  /** Whose expense it is (`submitted_by`). */
  readonly submittedBy: string | null;
}

/** True when nobody may approve their own expense: the switch is on and two or more people can approve. */
export function expenseSeparationApplies(
  facts: Pick<ExpenseApprovalFacts, 'separateApproval' | 'approverCount'>,
): boolean {
  return facts.separateApproval && facts.approverCount >= 2;
}

/** Why `userId` may not approve this expense, or null when they may (their right is checked elsewhere). */
export function expenseApproveRefusal(facts: ExpenseApprovalFacts, userId: string): 'own_expense' | null {
  if (!expenseSeparationApplies(facts)) return null;
  return facts.submittedBy !== null && facts.submittedBy === userId ? 'own_expense' : null;
}

export const OWN_EXPENSE_WORDS =
  'This is your own expense, so someone else approves it. Ledger keeps spending and approving apart when two or more people can approve expenses.';

/** The line shown next to the approver picker about the rule. */
export function expenseRuleWords(
  facts: Pick<ExpenseApprovalFacts, 'separateApproval' | 'approverCount'>,
): string {
  if (!facts.separateApproval) return 'Anyone who can approve expenses may approve their own.';
  if (facts.approverCount <= 1)
    return 'You are the only approver. Ledger lets you approve your own expenses.';
  return 'Nobody approves their own expense. Pick someone else.';
}

export type ExpenseShown =
  'draft' | 'waiting' | 'rejected' | 'approved' | 'to_pay_back' | 'paid_back' | 'void';

/** What a person should read for an expense: a card expense is done once approved; a reimbursement waits to be paid back. */
export function expenseShown(kind: ExpenseKind, status: ExpenseStatus): ExpenseShown {
  if (status === 'submitted') return 'waiting';
  if (status === 'approved') return kind === 'reimbursement' ? 'to_pay_back' : 'approved';
  if (status === 'paid') return 'paid_back';
  return status;
}

export const EXPENSE_SHOWN_WORDS: Readonly<Record<ExpenseShown, string>> = {
  draft: 'Draft',
  waiting: 'Waiting for approval',
  rejected: 'Sent back',
  approved: 'Approved',
  to_pay_back: 'To pay back',
  paid_back: 'Paid back',
  void: 'Void',
};

/** The one bank payment for several approved reimbursements: their sum. Refuses an empty pick or a non positive amount. */
export function reimbursementTotal(amounts: readonly Cents[]): Cents {
  if (amounts.length === 0) throw new Error('Pick at least one expense to pay back.');
  if (amounts.some((cents) => cents <= ZERO))
    throw new Error('Each expense paid back has an amount above zero.');
  return amounts.reduce((sum, cents) => sum + cents, ZERO);
}

/** People paid back in one payment, with their totals, in the order they first appear. */
export function payeesOf<
  T extends {
    readonly personId: string | null;
    readonly personName: string | null;
    readonly amountCents: Cents;
  },
>(
  picked: readonly T[],
): {
  readonly personId: string | null;
  readonly personName: string;
  readonly count: number;
  readonly totalCents: Cents;
}[] {
  const out = new Map<
    string,
    { personId: string | null; personName: string; count: number; totalCents: Cents }
  >();
  for (const row of picked) {
    const key = row.personId ?? 'nobody';
    const found = out.get(key);
    if (found) {
      found.count += 1;
      found.totalCents += row.amountCents;
    } else
      out.set(key, {
        personId: row.personId,
        personName: row.personName ?? 'Someone who left',
        count: 1,
        totalCents: row.amountCents,
      });
  }
  return [...out.values()];
}
