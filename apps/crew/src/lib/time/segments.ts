/**
 * The punch model (docs/crew/SPEC.md 4.2): the allowed sequence, the work date of a punch, double
 * taps, and `buildSegments`, which turns one person's live punches for a work date into work, paid
 * break and unpaid break segments. Missing punches are never guessed **(choice)**: an open clock in
 * or an open break counts no time after the last punch and is flagged for a supervisor. Pure module.
 */
import type { BreakKind } from './presets';
import { wallClock } from './zone';

export const PUNCH_KINDS = ['in', 'out', 'break_start', 'break_end', 'switch'] as const;
export type PunchKind = (typeof PUNCH_KINDS)[number];

/** Where a person stands in their day. */
export type ClockState = 'off' | 'working' | 'on_break';

export interface EnginePunch {
  readonly id: string;
  readonly kind: PunchKind;
  readonly breakKind: BreakKind | null;
  readonly at: Date;
  readonly areaId: string | null;
  readonly pulseJobId: string | null;
  /** False for an offline PIN that failed (SPEC 6.2). */
  readonly verified?: boolean;
  readonly flags?: readonly string[];
  readonly insideFence?: boolean | null;
}

export type SegmentKind = 'work' | 'paid_break' | 'unpaid_break';

export interface Segment {
  readonly kind: SegmentKind;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly seconds: number;
  readonly areaId: string | null;
  readonly pulseJobId: string | null;
  /** For breaks: meal or rest. */
  readonly breakKind: BreakKind | null;
}

export type SequenceProblem = 'missing_out' | 'missing_break_end' | 'sequence' | 'overlap';

export interface SegmentResult {
  readonly segments: readonly Segment[];
  readonly problems: readonly SequenceProblem[];
  /** Punches that counted (double taps dropped). */
  readonly kept: readonly EnginePunch[];
  readonly state: ClockState;
}

/** Same kind for the same person within this many seconds is a double tap (SPEC 4.2). */
export const DOUBLE_TAP_SECONDS = 60;
/** A clock in takes the work date of a shift that starts within this many minutes of it. */
export const SHIFT_MATCH_MINUTES = 120;

/** What a person may tap next from a state (SPEC 4.2 allowed sequence). */
export function allowedNext(state: ClockState): readonly PunchKind[] {
  if (state === 'off') return ['in'];
  if (state === 'working') return ['break_start', 'switch', 'out'];
  return ['break_end'];
}

/** The state after a tap, or null when the tap breaks the sequence. */
export function nextState(state: ClockState, kind: PunchKind): ClockState | null {
  if (!allowedNext(state).includes(kind)) return null;
  if (kind === 'in' || kind === 'break_end' || kind === 'switch') return 'working';
  if (kind === 'break_start') return 'on_break';
  return 'off';
}

/** The state after a run of punches in time order, ignoring taps that break the sequence. */
export function stateAfter(punches: readonly Pick<EnginePunch, 'kind'>[]): ClockState {
  let state: ClockState = 'off';
  for (const punch of punches) state = nextState(state, punch.kind) ?? state;
  return state;
}

/** True when this tap repeats the last one within 60 seconds. */
export function isDoubleTap(
  previous: Pick<EnginePunch, 'kind' | 'at'> | null | undefined,
  kind: PunchKind,
  at: Date,
): boolean {
  if (!previous || previous.kind !== kind) return false;
  return Math.abs(at.getTime() - previous.at.getTime()) < DOUBLE_TAP_SECONDS * 1000;
}

export interface ShiftStart {
  readonly workDate: string;
  readonly startAt: Date;
}

/**
 * The work date of a clock in: the work date of the person's scheduled shift whose start is within
 * 120 minutes of the punch (the closest one), else the site local date of the punch.
 */
export function workDateForClockIn(at: Date, shifts: readonly ShiftStart[], timeZone: string): string {
  let best: ShiftStart | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const shift of shifts) {
    const gap = Math.abs(shift.startAt.getTime() - at.getTime());
    if (gap <= SHIFT_MATCH_MINUTES * 60_000 && gap < bestGap) {
      best = shift;
      bestGap = gap;
    }
  }
  return best ? best.workDate : wallClock(at, timeZone).date;
}

/** A meal under this many minutes is paid (`site_rules.short_break_paid_under_minutes`). */
export interface SegmentRules {
  readonly shortBreakPaidUnderMinutes: number;
}

/**
 * Optional times to count from instead of the real ones (rounded clock in and clock out), by punch
 * id. Clamped so a rounded time never passes a neighboring punch.
 */
export type CountFrom = ReadonlyMap<string, Date>;

const seconds = (from: Date, to: Date): number =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

/**
 * `reviewed`: a supervisor fixed something on this day (a punch edit), so a punch that once arrived
 * out of order (flag `sequence`) no longer counts as a problem by itself. The day is then judged by
 * its punches alone: a real gap still shows as missing, out of order or clocked in twice.
 */
export interface SegmentOptions {
  readonly reviewed?: boolean;
}

export function buildSegments(
  punches: readonly EnginePunch[],
  rules: SegmentRules,
  countFrom: CountFrom = new Map(),
  options: SegmentOptions = {},
): SegmentResult {
  const sorted = [...punches].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
  const kept: EnginePunch[] = [];
  for (const punch of sorted) {
    if (isDoubleTap(kept.at(-1), punch.kind, punch.at)) continue;
    kept.push(punch);
  }
  const effective = kept.map((punch, index) => {
    const wanted = countFrom.get(punch.id);
    if (!wanted) return punch.at;
    const before = kept[index - 1]?.at;
    const after = kept[index + 1]?.at;
    let time = wanted.getTime();
    if (after && time > after.getTime()) time = after.getTime();
    if (before && time < before.getTime()) time = before.getTime();
    return new Date(time);
  });
  const segments: Segment[] = [];
  const problems = new Set<SequenceProblem>();
  let state = 'off' as ClockState;
  let openAt: Date | null = null;
  let openArea: string | null = null;
  let openJob: string | null = null;
  let openBreak: BreakKind | null = null;

  const closeWork = (at: Date) => {
    if (openAt)
      segments.push({
        kind: 'work',
        startAt: openAt,
        endAt: at,
        seconds: seconds(openAt, at),
        areaId: openArea,
        pulseJobId: openJob,
        breakKind: null,
      });
  };
  const closeBreak = (at: Date) => {
    if (!openAt) return;
    const secs = seconds(openAt, at);
    const paid = openBreak === 'rest' || secs < rules.shortBreakPaidUnderMinutes * 60;
    segments.push({
      kind: paid ? 'paid_break' : 'unpaid_break',
      startAt: openAt,
      endAt: at,
      seconds: secs,
      areaId: openArea,
      pulseJobId: openJob,
      breakKind: openBreak ?? 'meal',
    });
  };

  kept.forEach((punch, index) => {
    const at = effective[index]!;
    if (!options.reviewed && punch.flags?.includes('sequence')) problems.add('sequence');
    switch (punch.kind) {
      case 'in':
        if (state === 'off') {
          state = 'working';
          openAt = at;
          openArea = punch.areaId;
          openJob = punch.pulseJobId;
        } else problems.add(state === 'working' ? 'overlap' : 'sequence');
        break;
      case 'out':
        if (state === 'working') closeWork(at);
        else if (state === 'on_break') problems.add('missing_break_end');
        else problems.add('sequence');
        if (state !== 'off') {
          state = 'off';
          openAt = null;
        }
        break;
      case 'break_start':
        if (state === 'working') {
          closeWork(at);
          state = 'on_break';
          openAt = at;
          openBreak = punch.breakKind ?? 'meal';
        } else problems.add('sequence');
        break;
      case 'break_end':
        if (state === 'on_break') {
          closeBreak(at);
          state = 'working';
          openAt = at;
          openBreak = null;
        } else problems.add('sequence');
        break;
      case 'switch':
        if (state === 'working') {
          closeWork(at);
          openAt = at;
          openArea = punch.areaId ?? openArea;
          openJob = punch.pulseJobId;
        } else problems.add('sequence');
        break;
    }
  });
  if (state === 'working') problems.add('missing_out');
  if (state === 'on_break') {
    problems.add('missing_break_end');
    problems.add('missing_out');
  }
  return { segments, problems: [...problems], kept, state };
}

/** An open shift older than this is a forgotten clock out, not a shift still going (the 16 hour `long_day` line). */
export const OPEN_SHIFT_LIMIT_MINUTES = 960;

/**
 * The part of an open run (the punches after the last clock out, in time order) that is still going
 * at `at`. A clock in more than 16 hours after the run's first clock in starts a new run (the person
 * forgot to clock out and came back the next day), and a run whose clock in is more than 16 hours old
 * is not going any more. Pure.
 */
export function currentRun<T>(
  run: readonly T[],
  at: number,
  kindOf: (punch: T) => PunchKind,
  timeOf: (punch: T) => number,
): T[] {
  const limit = OPEN_SHIFT_LIMIT_MINUTES * 60_000;
  let start = 0;
  let firstIn: number | null = null;
  run.forEach((punch, index) => {
    if (kindOf(punch) !== 'in') return;
    if (firstIn === null || timeOf(punch) - firstIn > limit) {
      firstIn = timeOf(punch);
      start = index;
    }
  });
  if (firstIn !== null && at - firstIn > limit) return [];
  return run.slice(start);
}
