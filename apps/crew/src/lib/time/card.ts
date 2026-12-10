/**
 * Time cards (docs/crew/SPEC.md 4.6): one person's overtime week built from live punches, with
 * rounding (4.3), segments and paid breaks (4.2), the break checks (4.5), the overtime split (4.4)
 * and the "Needs a fix" exceptions. The database rebuild (`rebuildTimeCards`) stores exactly what
 * this returns, so a fresh build always matches. Pure module.
 */
import { checkBreaks, type BreakCheck } from './breaks';
import { splitWeek } from './overtime';
import type { RuleSet } from './presets';
import { roundPunch, secondsToMinutes } from './round';
import { buildSegments, type EnginePunch, type Segment } from './segments';
import { weekDates } from './zone';

/** Exceptions that stop approval (SPEC 4.6). */
export const BLOCKING_EXCEPTIONS = [
  'missing_out',
  'missing_break_end',
  'sequence',
  'unverified',
  'overlap',
] as const;
/** Exceptions shown that an approver may tick "OK as is". */
export const WARNING_EXCEPTIONS = [
  'meal_missed',
  'meal_short',
  'outside_fence',
  'clock_skew',
  'long_day',
  'no_shift',
  'photo_missing',
  'long_offline',
] as const;
export type TimeException = (typeof BLOCKING_EXCEPTIONS)[number] | (typeof WARNING_EXCEPTIONS)[number];

export const EXCEPTION_LABELS: Readonly<Record<TimeException, string>> = {
  missing_out: 'No clock out',
  missing_break_end: 'Break with no end',
  sequence: 'Punches out of order',
  unverified: 'PIN did not match',
  overlap: 'Clocked in twice',
  meal_missed: 'Meal missed',
  meal_short: 'Meal short',
  outside_fence: 'Clocked in far from the site',
  clock_skew: 'Tablet clock was off',
  long_day: 'Over 16 hours',
  no_shift: 'Worked with no shift',
  photo_missing: 'No photo',
  long_offline: 'Sent after 3 days offline',
};

export const isBlocking = (exception: string): boolean =>
  (BLOCKING_EXCEPTIONS as readonly string[]).includes(exception);

/** Worked minutes over this make a `long_day` warning (16 hours). */
export const LONG_DAY_MINUTES = 960;

export interface CardPunch extends EnginePunch {
  readonly workDate: string;
  readonly siteId: string;
}

export interface DayCard {
  readonly workDate: string;
  readonly siteId: string | null;
  readonly firstIn: Date | null;
  readonly lastOut: Date | null;
  readonly roundedIn: Date | null;
  readonly roundedOut: Date | null;
  readonly segments: readonly Segment[];
  readonly workedMinutes: number;
  readonly paidBreakMinutes: number;
  readonly unpaidBreakMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly exceptions: readonly TimeException[];
  readonly breakChecks: readonly BreakCheck[];
  readonly why: readonly string[];
  /** Rounded time per punch id, for in and out punches that moved. */
  readonly rounded: ReadonlyMap<string, Date>;
}

export interface WeekCard {
  readonly weekStart: string;
  readonly days: readonly DayCard[];
  readonly workedMinutes: number;
  readonly regularMinutes: number;
  readonly otMinutes: number;
  readonly dtMinutes: number;
  readonly blocking: number;
}

export interface BuildWeekInput {
  readonly weekStart: string;
  readonly timeZone: string;
  readonly rules: RuleSet;
  readonly punches: readonly CardPunch[];
  /** Work dates that had a scheduled shift (else worked days get `no_shift`). */
  readonly shiftDates?: ReadonlySet<string>;
  readonly exempt?: boolean;
  /** Work dates a supervisor fixed with a punch edit (see `buildSegments` `reviewed`). */
  readonly reviewedDates?: ReadonlySet<string>;
}

function buildDay(
  workDate: string,
  punches: readonly CardPunch[],
  input: BuildWeekInput,
): Omit<DayCard, 'regularMinutes' | 'otMinutes' | 'dtMinutes' | 'why'> {
  const { rules, timeZone } = input;
  const rounded = new Map<string, Date>();
  for (const punch of punches) {
    if (punch.kind !== 'in' && punch.kind !== 'out') continue;
    const moved = roundPunch(punch.at, punch.kind, rules.roundingMode, rules.roundIncrementMinutes, timeZone);
    if (moved.getTime() !== punch.at.getTime()) rounded.set(punch.id, moved);
  }
  const reviewed = input.reviewedDates?.has(workDate) ?? false;
  const result = buildSegments(punches, rules, rounded, { reviewed });
  const sum = (kind: Segment['kind']) =>
    result.segments
      .filter((segment) => segment.kind === kind)
      .reduce((total, segment) => total + segment.seconds, 0);
  const workSeconds = sum('work');
  const paidSeconds = sum('paid_break');
  const unpaidSeconds = sum('unpaid_break');
  const workedMinutes = secondsToMinutes(workSeconds + paidSeconds);
  const exceptions = new Set<TimeException>(result.problems);
  const breakChecks = checkBreaks(rules.breaks, result.segments, workedMinutes);
  for (const check of breakChecks) exceptions.add(check.flag);
  for (const punch of result.kept) {
    if (punch.verified === false) exceptions.add('unverified');
    if (punch.insideFence === false) exceptions.add('outside_fence');
    for (const flag of punch.flags ?? [])
      if (
        flag === 'clock_skew' ||
        flag === 'photo_missing' ||
        flag === 'long_offline' ||
        (flag === 'sequence' && !reviewed)
      )
        exceptions.add(flag);
  }
  if (workedMinutes > LONG_DAY_MINUTES) exceptions.add('long_day');
  if (workedMinutes > 0 && input.shiftDates && !input.shiftDates.has(workDate)) exceptions.add('no_shift');
  const ins = result.kept.filter((punch) => punch.kind === 'in');
  const outs = result.kept.filter((punch) => punch.kind === 'out');
  const firstIn = ins[0] ?? null;
  const lastOut = outs.at(-1) ?? null;
  return {
    workDate,
    siteId: punches[0]?.siteId ?? null,
    firstIn: firstIn?.at ?? null,
    lastOut: lastOut?.at ?? null,
    roundedIn: firstIn ? (rounded.get(firstIn.id) ?? firstIn.at) : null,
    roundedOut: lastOut ? (rounded.get(lastOut.id) ?? lastOut.at) : null,
    segments: result.segments,
    workedMinutes,
    paidBreakMinutes: secondsToMinutes(paidSeconds),
    unpaidBreakMinutes: secondsToMinutes(unpaidSeconds),
    exceptions: [...exceptions].sort(),
    breakChecks,
    rounded,
  };
}

/** One person's overtime week. Days with no punches are left out. */
export function buildWeekCard(input: BuildWeekInput): WeekCard {
  const byDate = new Map<string, CardPunch[]>();
  for (const punch of input.punches) {
    const list = byDate.get(punch.workDate) ?? [];
    list.push(punch);
    byDate.set(punch.workDate, list);
  }
  const dates = weekDates(input.weekStart);
  const built = dates.map((date) => (byDate.has(date) ? buildDay(date, byDate.get(date)!, input) : null));
  const split = splitWeek(
    dates.map((date, index) => ({ date, workedMinutes: built[index]?.workedMinutes ?? 0 })),
    input.rules,
    { exempt: input.exempt },
  );
  const days: DayCard[] = [];
  built.forEach((day, index) => {
    if (!day) return;
    const part = split.days[index]!;
    days.push({
      ...day,
      regularMinutes: part.regularMinutes,
      otMinutes: part.otMinutes,
      dtMinutes: part.dtMinutes,
      why: part.why,
    });
  });
  return {
    weekStart: input.weekStart,
    days,
    workedMinutes: split.workedMinutes,
    regularMinutes: split.regularMinutes,
    otMinutes: split.otMinutes,
    dtMinutes: split.dtMinutes,
    blocking: days.filter((day) => day.exceptions.some(isBlocking)).length,
  };
}
