/**
 * Pure rules of the Overhead page and of repeating company costs (docs/integration/OVERHEAD.md):
 * which months the page shows, which months count in the 3 month average, the day a repeating
 * cost falls on in a month, and which months a repeating cost still has to make. Dates are
 * `YYYY-MM-DD` strings and months are their first day (`YYYY-MM-01`). Shared by the server and
 * the page, so the run dates on screen are the ones the tick uses. Also the hand over between Pulse
 * and KitStak Ledger (F-130): who makes repeating costs, and the day Pulse took them back.
 */
import { addMonths, endOfMonth, startOfMonth } from './profit/calendar';

/** How many full months the page shows before this month. */
export const OVERHEAD_FULL_MONTHS = 12;
/** The average column and the suggested overhead per hour use this many full months. */
export const OVERHEAD_AVERAGE_MONTHS = 3;
/** A repeating cost catches up at most this many months in one run. */
export const RECURRING_CATCH_UP_LIMIT = 12;

/** The months of the page: this month first, then `fullMonths` full months before it (newest first). */
export function overheadMonths(today: string, fullMonths: number = OVERHEAD_FULL_MONTHS): string[] {
  const current = startOfMonth(today);
  const count = Math.max(0, Math.min(Math.trunc(fullMonths), 120));
  return Array.from({ length: count + 1 }, (_, index) => addMonths(current, -index));
}

/** The full months before this month that the average uses, newest first. */
export function averageMonths(today: string, count: number = OVERHEAD_AVERAGE_MONTHS): string[] {
  const current = startOfMonth(today);
  return Array.from({ length: count }, (_, index) => addMonths(current, -(index + 1)));
}

/** "repeat:<id>:<YYYY-MM>": the source ref of the cost a repeating cost made for one month. */
export const repeatRef = (id: string, month: string): string => `repeat:${id}:${month.slice(0, 7)}`;

/** The month (`YYYY-MM-01`) a repeat source ref points at, or null when it is not one. */
export function repeatRefMonth(ref: string | null | undefined): string | null {
  const match = /^repeat:[0-9a-f-]{36}:(\d{4}-\d{2})$/i.exec(ref ?? '');
  return match ? `${match[1]}-01` : null;
}

/** The day a repeating cost falls on in a month: its day (1 to 28), or the last day of the month when it has none. */
export function runDateFor(month: string, dayOfMonth: number | null): string {
  if (dayOfMonth === null) return endOfMonth(month);
  const day = Math.min(Math.max(Math.trunc(dayOfMonth), 1), 28);
  return `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

export interface RepeatSchedule {
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly dayOfMonth: number | null;
}

export interface DueRuns {
  /** Runs to make now, oldest first, at most `limit`. */
  readonly runs: readonly { readonly month: string; readonly runDate: string }[];
  /** Due runs in a closed month: not made, and counted. */
  readonly closed: readonly string[];
}

/**
 * The runs a repeating cost still has to make by `today`: one per month from the month it starts,
 * dated `runDateFor`, on or after `startsOn`, on or before `endsOn` and on or before today, and not
 * in `made`. A run in a closed month is left out of `runs` and listed in `closed`, so a closed month
 * never uses up the catch up limit.
 */
export function dueRuns(
  schedule: RepeatSchedule,
  today: string,
  made: ReadonlySet<string>,
  closed: ReadonlySet<string>,
  limit: number = RECURRING_CATCH_UP_LIMIT,
): DueRuns {
  const runs: { month: string; runDate: string }[] = [];
  const skipped: string[] = [];
  const last = startOfMonth(today);
  for (let month = startOfMonth(schedule.startsOn); month <= last; month = addMonths(month, 1)) {
    const runDate = runDateFor(month, schedule.dayOfMonth);
    if (runDate < schedule.startsOn || runDate > today) continue;
    if (schedule.endsOn && runDate > schedule.endsOn) break;
    if (made.has(month)) continue;
    if (closed.has(month)) {
      skipped.push(month);
      continue;
    }
    if (runs.length < limit) runs.push({ month, runDate });
  }
  return { runs, closed: skipped };
}

/**
 * The next day a repeating cost makes a cost: the oldest run still due (made on the next tick), or
 * the first run after today. Null when it has ended.
 */
export function nextRunDate(
  schedule: RepeatSchedule,
  today: string,
  made: ReadonlySet<string>,
  closed: ReadonlySet<string>,
): string | null {
  const due = dueRuns(schedule, today, made, closed, 1).runs[0];
  if (due) return due.runDate;
  let month = startOfMonth(today > schedule.startsOn ? today : schedule.startsOn);
  for (let step = 0; step < 3; step += 1, month = addMonths(month, 1)) {
    const runDate = runDateFor(month, schedule.dayOfMonth);
    if (schedule.endsOn && runDate > schedule.endsOn) return null;
    if (runDate > today && runDate >= schedule.startsOn) return runDate;
  }
  return null;
}

/** Which app made the repeating costs at the last run: Pulse itself, or Ledger's recurring bills. */
export type RepeatsMadeBy = 'pulse' | 'ledger';

export interface RepeatHandover {
  /** Who made them at the last run. Null before the first run that looked. */
  readonly madeBy: RepeatsMadeBy | null;
  /**
   * The first day Pulse made them again after Ledger made them. Pulse makes no month before the one
   * this day falls in (the takeover month), so a month Ledger's recurring bill covered is never made
   * by Pulse too; in the takeover month itself Pulse makes its run only when no Ledger cost of the
   * same category counts there (`takeoverSkips`). Null when Ledger never made them: then Pulse makes
   * every month from each repeating cost's first month.
   */
  readonly pulseSince: string | null;
}

/**
 * The hand over after a run that found Ledger making the repeating costs (`ledgerMakes`) or not,
 * on `today`. Null when nothing changes, so a run writes only when the maker changes. When Pulse
 * takes over from Ledger, `pulseSince` becomes today: the runs Ledger had made stay Ledger's. When
 * Ledger takes over, `pulseSince` is kept, so the months Pulse made meanwhile stay counted as Pulse's.
 */
export function nextHandover(
  current: RepeatHandover,
  ledgerMakes: boolean,
  today: string,
): RepeatHandover | null {
  if (ledgerMakes)
    return current.madeBy === 'ledger' ? null : { madeBy: 'ledger', pulseSince: current.pulseSince };
  if (current.madeBy === 'pulse') return null;
  if (current.madeBy === 'ledger') return { madeBy: 'pulse', pulseSince: today };
  return { madeBy: 'pulse', pulseSince: current.pulseSince };
}

/** The month the hand over day falls in (`YYYY-MM-01`), or null with no hand over day. */
export function takeoverMonth(pulseSince: string | null): string | null {
  return pulseSince ? startOfMonth(pulseSince) : null;
}

/**
 * The schedule Pulse runs: the repeating cost's own, starting no earlier than the first day of the
 * takeover month. Whether Ledger covered that month depends on Ledger's own run day, not Pulse's, so
 * the month is decided by what counts in it (`takeoverSkips`), not by comparing run days.
 */
export function pulseSchedule(schedule: RepeatSchedule, pulseSince: string | null): RepeatSchedule {
  const from = takeoverMonth(pulseSince);
  if (!from || from <= schedule.startsOn) return schedule;
  return { ...schedule, startsOn: from };
}

/**
 * The months a repeating cost of `category` must not make: the ones already made, plus the takeover
 * month when a live Ledger cost of the same category counts in it (`ledgerCategories`, read from that
 * month only). Kept to that one month so a different bill in the same category cannot hold back any
 * other month.
 */
export function takeoverSkips(
  made: ReadonlySet<string>,
  pulseSince: string | null,
  category: string,
  ledgerCategories: ReadonlySet<string>,
): ReadonlySet<string> {
  const month = takeoverMonth(pulseSince);
  if (!month || !ledgerCategories.has(category) || made.has(month)) return made;
  return new Set([...made, month]);
}

/**
 * The day the page counts Pulse's runs from: the stored day, or today while the last run still found
 * Ledger making them (the next run that finds Ledger stopped takes them back from that day).
 */
export function pulseSinceOn(handover: RepeatHandover, today: string): string | null {
  return handover.madeBy === 'ledger' ? today : handover.pulseSince;
}
