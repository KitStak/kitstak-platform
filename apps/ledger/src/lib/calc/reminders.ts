/**
 * Payment reminders and promises to pay (docs/ledger/SPEC.md 4.6.2, 4.6.3), as pure functions.
 *
 * A rule is an offset in days from the due date (negative is before it), optionally repeating
 * every N days up to a count. On each tick, at 09:00 org time or later on a working day, an
 * invoice gets the reminder for the latest offset it has reached, when all hold: it is sent or part
 * paid, its undisputed balance is above 0, reminders are on for the customer and the invoice, no
 * promise to pay is pending for it, it has had fewer than 6 reminders, and that offset was never
 * sent before (and no later one was). Offsets it skipped while Ledger was not watching are not
 * sent late. One email per customer per day lists every invoice due a reminder.
 */
import { daysBetween, weekdayOf } from '@/lib/dates';
import type { Cents } from '@/lib/money';

const ZERO = BigInt(0);

/** At most this many reminders per invoice (4.6.2). */
export const MAX_REMINDERS_PER_INVOICE = 6;
/** Reminders go out at or after this hour, org time. */
export const REMINDER_HOUR = 9;
/** The longest a repeating rule is followed, in days past due, so a broken rule can never loop. */
const MAX_DAYS = 3650;

export interface ReminderRuleLike {
  readonly offsetDays: number;
  readonly repeatEveryDays: number | null;
  readonly maxCount: number | null;
  readonly active: boolean;
}

/** Every offset a rule fires at, up to `upToDays` past due. */
export function ruleOffsets(rule: ReminderRuleLike, upToDays: number): number[] {
  if (!rule.active || rule.offsetDays > upToDays) return [];
  if (!rule.repeatEveryDays) return [rule.offsetDays];
  const limit = rule.maxCount ?? MAX_REMINDERS_PER_INVOICE;
  const out: number[] = [];
  for (
    let offset = rule.offsetDays;
    offset <= Math.min(upToDays, MAX_DAYS) && out.length < limit;
    offset += rule.repeatEveryDays
  )
    out.push(offset);
  return out;
}

/** The latest offset reached at `daysPastDue`, with the rule it comes from, or null before the first. */
export function currentOffset<R extends ReminderRuleLike>(
  rules: readonly R[],
  daysPastDue: number,
): { readonly offset: number; readonly rule: R } | null {
  let best: { offset: number; rule: R } | null = null;
  for (const rule of rules) {
    const offsets = ruleOffsets(rule, daysPastDue);
    const last = offsets[offsets.length - 1];
    if (last !== undefined && (best === null || last > best.offset)) best = { offset: last, rule };
  }
  return best;
}

export interface ReminderCandidate {
  readonly invoiceId: string;
  readonly customerId: string;
  readonly dueDate: string;
  readonly undisputedCents: Cents;
  readonly invoiceRemindersOn: boolean;
  readonly customerRemindersOn: boolean;
  readonly promisePending: boolean;
  /** Offsets already sent for this invoice. */
  readonly sentOffsets: readonly number[];
}

export interface ReminderPlanInput<R extends ReminderRuleLike> {
  readonly today: string;
  /** The hour now, 0 to 23, org time. */
  readonly hour: number;
  /** Working days, 0 Sunday to 6 Saturday (`settings.working_days`). */
  readonly workingDays: readonly number[];
  readonly rules: readonly R[];
  readonly candidates: readonly ReminderCandidate[];
  /** Customers who already got a reminder today. */
  readonly sentToday?: ReadonlySet<string>;
  readonly maxPerInvoice?: number;
}

export interface PlannedReminder<R extends ReminderRuleLike> {
  readonly invoiceId: string;
  readonly offset: number;
  readonly daysPastDue: number;
  readonly rule: R;
}

/** Why a tick sends nothing today, or null when it may send. */
export function reminderDayProblem(
  today: string,
  hour: number,
  workingDays: readonly number[],
): string | null {
  if (!workingDays.includes(weekdayOf(today))) return 'Today is not a working day.';
  if (hour < REMINDER_HOUR) return 'Reminders go out at 9:00.';
  return null;
}

/** Plans today's reminders: one group per customer, each listing its invoices. */
export function planReminders<R extends ReminderRuleLike>(
  input: ReminderPlanInput<R>,
): Map<string, PlannedReminder<R>[]> {
  const out = new Map<string, PlannedReminder<R>[]>();
  if (reminderDayProblem(input.today, input.hour, input.workingDays)) return out;
  const cap = input.maxPerInvoice ?? MAX_REMINDERS_PER_INVOICE;
  for (const candidate of input.candidates) {
    if (input.sentToday?.has(candidate.customerId)) continue;
    if (!candidate.invoiceRemindersOn || !candidate.customerRemindersOn || candidate.promisePending) continue;
    if (candidate.undisputedCents <= ZERO) continue;
    if (candidate.sentOffsets.length >= cap) continue;
    const days = daysBetween(candidate.dueDate, input.today);
    const current = currentOffset(input.rules, days);
    if (!current) continue;
    if (candidate.sentOffsets.includes(current.offset)) continue;
    if (candidate.sentOffsets.some((offset) => offset > current.offset)) continue;
    const list = out.get(candidate.customerId) ?? [];
    list.push({
      invoiceId: candidate.invoiceId,
      offset: current.offset,
      daysPastDue: days,
      rule: current.rule,
    });
    out.set(candidate.customerId, list);
  }
  return out;
}

/** Fills `{customer}`, `{invoices}` and `{link}` in a reminder's wording. Unknown fields stay as typed. */
export function fillReminder(
  text: string,
  fields: { readonly customer: string; readonly invoices: string; readonly link: string },
): string {
  return text.replace(
    /\{(customer|invoices|link)\}/g,
    (_match, name: 'customer' | 'invoices' | 'link') => fields[name],
  );
}

/** A promise's outcome (4.6.3): kept when the promised amount (or the whole balance) is paid by the date plus the grace days. */
export type PromiseOutcome = 'kept' | 'missed' | 'pending';

export function promiseOutcome(input: {
  readonly today: string;
  readonly promisedDate: string;
  readonly graceDays: number;
  /** Null: the whole balance was promised. */
  readonly amountCents: Cents | null;
  /** Paid, credited or written off on those invoices since the promise was made, up to the deadline. */
  readonly paidSinceCents: Cents;
  /** What is still owed on those invoices now. */
  readonly balanceNowCents: Cents;
}): PromiseOutcome {
  const met =
    input.amountCents === null
      ? input.balanceNowCents <= ZERO
      : input.paidSinceCents >= input.amountCents || input.balanceNowCents <= ZERO;
  if (met) return 'kept';
  const deadline = daysBetween(input.promisedDate, input.today);
  return deadline > input.graceDays ? 'missed' : 'pending';
}
