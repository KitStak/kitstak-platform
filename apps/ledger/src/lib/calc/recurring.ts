/**
 * Run dates of recurring invoice templates (docs/ledger/SPEC.md 4.5.9). Pure, unit tested.
 *   weekly     on a weekday (0 Sunday to 6 Saturday)
 *   monthly    on a day 1 to 28, or the last day of the month
 *   quarterly  on a month of the quarter (1 is Jan, Apr, Jul, Oct) and a day, or its last day
 */
import { addDays, daysInMonth, isoOf, weekdayOf } from '@/lib/dates';

export type Cadence = 'weekly' | 'monthly' | 'quarterly';

export interface CadenceRule {
  readonly cadence: Cadence;
  readonly weekday: number | null;
  readonly dayOfMonth: number | null;
  readonly lastDay: boolean;
  readonly monthOfQuarter: number | null;
}

/** The plain reason a cadence is not complete, or null. */
export function cadenceProblem(rule: CadenceRule): string | null {
  if (rule.cadence === 'weekly')
    return rule.weekday !== null && rule.weekday >= 0 && rule.weekday <= 6
      ? null
      : 'Pick the weekday it runs on.';
  if (!rule.lastDay && (rule.dayOfMonth === null || rule.dayOfMonth < 1 || rule.dayOfMonth > 28))
    return 'Pick a day from 1 to 28, or the last day of the month.';
  if (
    rule.cadence === 'quarterly' &&
    (rule.monthOfQuarter === null || rule.monthOfQuarter < 1 || rule.monthOfQuarter > 3)
  )
    return 'Pick the month of the quarter it runs in.';
  return null;
}

function runsInMonth(rule: CadenceRule, month: number): boolean {
  if (rule.cadence === 'monthly') return true;
  const first = rule.monthOfQuarter ?? 1;
  return (month - first) % 3 === 0;
}

function dayIn(rule: CadenceRule, year: number, month: number): number {
  const last = daysInMonth(year, month);
  return rule.lastDay ? last : Math.min(rule.dayOfMonth ?? 1, last);
}

/** The first run date on or after `date`. */
export function firstRunOnOrAfter(rule: CadenceRule, date: string): string {
  if (rule.cadence === 'weekly') {
    const gap = ((rule.weekday ?? 0) - weekdayOf(date) + 7) % 7;
    return addDays(date, gap);
  }
  let year = Number(date.slice(0, 4));
  let month = Number(date.slice(5, 7));
  for (let i = 0; i < 24; i += 1) {
    if (runsInMonth(rule, month)) {
      const candidate = isoOf(year, month, dayIn(rule, year, month));
      if (candidate >= date) return candidate;
    }
    month += 1;
    if (month === 13) {
      month = 1;
      year += 1;
    }
  }
  throw new RangeError('No run date found for this cadence.');
}

/** The run after `runDate`. */
export function nextRunAfter(rule: CadenceRule, runDate: string): string {
  return firstRunOnOrAfter(rule, addDays(runDate, 1));
}

/**
 * The run dates due on or before `today`, starting at `nextRunDate`, stopping at `endDate`, at most
 * `max` of them. Also the next run date after them.
 */
export function dueRuns(
  rule: CadenceRule,
  nextRunDate: string,
  today: string,
  endDate: string | null,
  max = 12,
): { readonly dates: readonly string[]; readonly next: string } {
  const dates: string[] = [];
  let next = nextRunDate;
  while (next <= today && (endDate === null || next <= endDate) && dates.length < max) {
    dates.push(next);
    next = nextRunAfter(rule, next);
  }
  return { dates, next };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const QUARTER_MONTHS = ['first', 'second', 'third'];

/** "Every month on day 1", "Every Monday", "Every quarter, last day of the second month". */
export function cadenceWords(rule: CadenceRule): string {
  if (rule.cadence === 'weekly') return `Every ${WEEKDAYS[rule.weekday ?? 0]}`;
  const day = rule.lastDay ? 'the last day' : `day ${rule.dayOfMonth ?? 1}`;
  if (rule.cadence === 'monthly') return `Every month on ${day}`;
  return `Every quarter on ${day} of the ${QUARTER_MONTHS[(rule.monthOfQuarter ?? 1) - 1]} month`;
}
