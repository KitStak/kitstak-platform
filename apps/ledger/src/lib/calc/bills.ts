/**
 * The rules of vendor bills (docs/ledger/SPEC.md 3.3 "Approve vs pay", 4.7), as pure functions, so the
 * server and the screens agree and every rule is unit tested:
 *
 *   approvalRule     who may approve a bill and who may pay it when `settings.separate_approval` is on
 *                    and two or more people can approve bills; with one approver the rule is off.
 *   autoApproves     a bill under `settings.auto_approve_below_cents` from a vendor marked auto approve
 *                    approves on entry.
 *   billLineAmount   a line is quantity times unit price (4.2 rounding), or a typed amount.
 *   billStatusFor    the status a posted bill or vendor credit has from its stored amounts.
 *   payDateOf        the date a bill is paid by: its pay date, else its due date, else its bill date.
 */
import { mulQuantityPrice, type Cents } from '@/lib/money';
import type { BillStatus } from '@/lib/ledger-enums';

const ZERO = BigInt(0);

export type BillKind = 'bill' | 'vendor_credit';

export interface ApprovalFacts {
  /** `settings.separate_approval`. */
  readonly separateApproval: boolean;
  /** People in the workspace whose Ledger rights include `bill:approve`. */
  readonly approverCount: number;
  /** Who entered the bill (`created_by`), null when a system or an import made it. */
  readonly enteredBy: string | null;
  /** Who approved it (`approved_by`), null before approval or when the auto approve rule did. */
  readonly approvedBy: string | null;
}

export type ApprovalRefusal = 'own_bill' | 'approved_it' | null;

/** True when the approve vs pay rule applies: the switch is on and two or more people can approve. */
export function separationApplies(facts: Pick<ApprovalFacts, 'separateApproval' | 'approverCount'>): boolean {
  return facts.separateApproval && facts.approverCount >= 2;
}

/** Why `userId` may not approve this bill, or null when they may (their right is checked elsewhere). */
export function approveRefusal(facts: ApprovalFacts, userId: string): ApprovalRefusal {
  if (!separationApplies(facts)) return null;
  return facts.enteredBy !== null && facts.enteredBy === userId ? 'own_bill' : null;
}

/** Why `userId` may not record a payment of this bill, or null when they may. */
export function payRefusal(facts: ApprovalFacts, userId: string): ApprovalRefusal {
  if (!separationApplies(facts)) return null;
  return facts.approvedBy !== null && facts.approvedBy === userId ? 'approved_it' : null;
}

/** The plain sentence for a refusal (SPEC 3.3). */
export function refusalWords(refusal: Exclude<ApprovalRefusal, null>): string {
  return refusal === 'own_bill'
    ? 'You entered this bill, so someone else approves it. Ledger keeps entering and approving apart when two or more people can approve bills.'
    : 'You approved this bill, so someone else records its payment. Ledger keeps approving and paying apart when two or more people can approve bills.';
}

/** The line shown on the approvals screens about the rule. */
export function approvalRuleWords(facts: Pick<ApprovalFacts, 'separateApproval' | 'approverCount'>): string {
  if (!facts.separateApproval)
    return 'Anyone who can approve bills may approve their own, and pay what they approved.';
  if (facts.approverCount <= 1) return 'You are the only approver. Ledger lets you approve your own bills.';
  return `${facts.approverCount} people can approve bills, so the person who enters a bill never approves it, and the person who approves it never pays it alone.`;
}

/** True when the auto approve rule approves this bill on entry (4.7.1). Vendor credits never auto approve. */
export function autoApproves(input: {
  readonly kind: BillKind;
  readonly totalCents: Cents;
  readonly limitCents: Cents | null;
  readonly vendorAutoApprove: boolean;
}): boolean {
  if (input.kind !== 'bill' || !input.vendorAutoApprove || input.limitCents === null) return false;
  return input.totalCents > ZERO && input.totalCents < input.limitCents;
}

export interface BillLineAmountInput {
  /** Decimal text, or null when the amount is typed. */
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  /** Whole cents, used when there is no quantity and price. */
  readonly amountCents: Cents | null;
}

/** A bill line's amount: quantity times unit price (4.2), else the typed amount, else null. */
export function billLineAmount(line: BillLineAmountInput): Cents | null {
  const hasQty = line.quantity !== null && line.quantity.trim() !== '';
  const hasPrice = line.unitPrice !== null && line.unitPrice.trim() !== '';
  if (hasQty && hasPrice) {
    try {
      return mulQuantityPrice(line.quantity!, line.unitPrice!);
    } catch {
      return null;
    }
  }
  return line.amountCents;
}

/** The status of a posted bill or vendor credit from its stored amounts (4.7.1). Drafts and voids stay as they are. */
export function billStatusFor(input: {
  readonly status: BillStatus;
  readonly balanceCents: Cents;
  readonly payOn: string | null;
}): BillStatus {
  if (input.status === 'draft' || input.status === 'void') return input.status;
  if (input.balanceCents <= ZERO) return 'paid';
  return input.payOn ? 'scheduled' : 'approved';
}

/** The date a bill should be paid by: its pay date, else its due date, else its bill date. */
export function payDateOf(bill: {
  readonly payOn: string | null;
  readonly dueDate: string | null;
  readonly billDate: string;
}): string {
  return bill.payOn ?? bill.dueDate ?? bill.billDate;
}

/**
 * One bill payment per vendor per pay date (SPEC 6 `/bills/pay`): picked bills grouped by vendor,
 * in the order the vendors first appear.
 */
export function groupForPayRun<T extends { readonly vendorId: string }>(
  picked: readonly T[],
): { readonly vendorId: string; readonly bills: readonly T[] }[] {
  const groups = new Map<string, T[]>();
  for (const row of picked) {
    const found = groups.get(row.vendorId);
    if (found) found.push(row);
    else groups.set(row.vendorId, [row]);
  }
  return [...groups.entries()].map(([vendorId, bills]) => ({ vendorId, bills }));
}
