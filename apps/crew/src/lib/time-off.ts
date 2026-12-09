/**
 * Time off rules (docs/crew/SPEC.md 4.8). Requests cover whole days or a number of hours per day;
 * balances are a ledger (plus or minus minutes, reasons set, adjust, used, import) and the balance is
 * the sum. No automatic accrual in the first release: payroll sets, adjusts or imports balances.
 *
 * Which days a request uses (`planTimeOffDays`):
 *   - a day with a scheduled shift is a work day: a full day uses the shift's paid minutes;
 *   - a day with no shift, in a week where the person has shifts, is a day off and uses nothing;
 *   - in a week not scheduled yet, Monday to Friday are work days of 8 hours (`DEFAULT_DAY_MINUTES`);
 *   - "hours per day" uses that many minutes on each work day.
 * Pure module.
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
import { addDays } from './dates';
import { hoursText } from './time/round';
import { weekdayOf, weekStartOf } from './time/zone';

export const DEFAULT_DAY_MINUTES = 480;
/** The longest request: about three months. */
export const MAX_REQUEST_DAYS = 93;

export const TIME_OFF_STATUSES = ['pending', 'approved', 'declined', 'cancelled'] as const;
export type TimeOffStatus = (typeof TIME_OFF_STATUSES)[number];

export const TIME_OFF_STATUS_LABELS: Readonly<Record<TimeOffStatus, string>> = {
  pending: 'Waiting',
  approved: 'Approved',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

export const LEDGER_REASONS = ['set', 'adjust', 'used', 'import'] as const;
export type LedgerReason = (typeof LEDGER_REASONS)[number];

export const LEDGER_REASON_LABELS: Readonly<Record<LedgerReason, string>> = {
  set: 'Balance set',
  adjust: 'Adjusted',
  used: 'Time off',
  import: 'Imported',
};

/** The three types every org starts with. */
export const DEFAULT_TIME_OFF_TYPES: readonly {
  readonly code: string;
  readonly name: string;
  readonly paid: boolean;
  readonly usesBalance: boolean;
  readonly color: string;
}[] = [
  { code: 'PTO', name: 'Paid time off', paid: true, usesBalance: true, color: '#2563eb' },
  { code: 'SICK', name: 'Sick', paid: true, usesBalance: true, color: '#d97706' },
  { code: 'UNPAID', name: 'Unpaid', paid: false, usesBalance: false, color: '#64748b' },
];

export interface PlanShift {
  readonly date: string;
  readonly paidMinutes: number;
}

export interface PlanInput {
  readonly startDate: string;
  readonly endDate: string;
  /** Null: a full scheduled day. */
  readonly minutesPerDay: number | null;
  /** The person's shifts in and around the range (published or draft). */
  readonly shifts: readonly PlanShift[];
  /** The site's first day of the week (0 Sunday to 6 Saturday). */
  readonly siteWeekStart: number;
  readonly defaultDayMinutes?: number;
}

export interface PlannedDay {
  readonly date: string;
  readonly minutes: number;
  readonly fromShift: boolean;
}

/** Each date from start to end, both included. */
export function datesBetween(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  for (let date = startDate; date <= endDate && out.length <= MAX_REQUEST_DAYS; date = addDays(date, 1))
    out.push(date);
  return out;
}

export function planTimeOffDays(input: PlanInput): PlannedDay[] {
  const byDate = new Map<string, number>();
  const scheduledWeeks = new Set<string>();
  for (const shift of input.shifts) {
    byDate.set(shift.date, (byDate.get(shift.date) ?? 0) + shift.paidMinutes);
    scheduledWeeks.add(weekStartOf(shift.date, input.siteWeekStart));
  }
  const fallback = input.defaultDayMinutes ?? DEFAULT_DAY_MINUTES;
  const out: PlannedDay[] = [];
  for (const date of datesBetween(input.startDate, input.endDate)) {
    const shiftMinutes = byDate.get(date);
    if (shiftMinutes !== undefined && shiftMinutes > 0) {
      out.push({ date, minutes: input.minutesPerDay ?? shiftMinutes, fromShift: true });
      continue;
    }
    if (scheduledWeeks.has(weekStartOf(date, input.siteWeekStart))) continue;
    const weekday = weekdayOf(date);
    if (weekday === 0 || weekday === 6) continue;
    out.push({ date, minutes: input.minutesPerDay ?? fallback, fromShift: false });
  }
  return out;
}

export const totalMinutes = (days: readonly { readonly minutes: number }[]): number =>
  days.reduce((sum, day) => sum + day.minutes, 0);

/** The balance: the sum of the ledger. */
export function balanceOf(entries: readonly { readonly minutes: number }[]): number {
  return entries.reduce((sum, entry) => sum + entry.minutes, 0);
}

/** The ledger row a "set the balance to" makes: the difference from what it is now. */
export function setDelta(current: number, target: number): number {
  return target - current;
}

/** The ledger rows approving a paid request makes: one minus row per day. */
export function usedRows(days: readonly PlannedDay[]): { readonly date: string; readonly minutes: number }[] {
  return days.filter((day) => day.minutes > 0).map((day) => ({ date: day.date, minutes: -day.minutes }));
}

/** "8.00 h" style hours for minutes, with a minus sign when below zero. */
export function balanceText(minutes: number): string {
  return `${minutes < 0 ? '-' : ''}${hoursText(Math.abs(minutes))} h`;
}

/** Hours typed by a person ("8", "7.5", "-4") to whole minutes; null when not a number. */
export function hoursToMinutes(value: string | number): number | null {
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 60);
}

/** "Mon Dec 7" or "Mon Dec 7 to Fri Dec 11". */
export function rangeText(startDate: string, endDate: string, format: (date: string) => string): string {
  return startDate === endDate ? format(startDate) : `${format(startDate)} to ${format(endDate)}`;
}

/** True when two date ranges share a day. */
export function rangesOverlap(
  a: { readonly startDate: string; readonly endDate: string },
  b: { readonly startDate: string; readonly endDate: string },
): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}
