/**
 * Due dates from payment terms (docs/ledger/SPEC.md 4.5.3). Pure, unit tested.
 *   due_on_receipt      due = issue date
 *   net_days            due = issue + days
 *   day_of_next_month   due = day `day` of the month after the issue month, clamped to its last day
 * A typed due date wins over the terms.
 */
import type { TermsKind } from '@/lib/ledger-enums';
import { addDays, daysInMonth, isIsoDate, isoOf } from '@/lib/dates';

export interface TermsRule {
  readonly kind: TermsKind;
  readonly days: number | null;
  readonly dayOfMonth: number | null;
}

export function dueDateFor(terms: TermsRule | null, issueDate: string, typedDueDate?: string | null): string {
  if (typedDueDate && isIsoDate(typedDueDate)) return typedDueDate;
  if (!terms || terms.kind === 'due_on_receipt') return issueDate;
  if (terms.kind === 'net_days') return addDays(issueDate, Math.max(0, terms.days ?? 0));
  const year = Number(issueDate.slice(0, 4));
  const month = Number(issueDate.slice(5, 7));
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const day = Math.min(Math.max(1, terms.dayOfMonth ?? 1), daysInMonth(nextYear, nextMonth));
  return isoOf(nextYear, nextMonth, day);
}
