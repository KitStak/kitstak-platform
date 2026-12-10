/**
 * Attendance rules (docs/crew/SPEC.md 4.7): raw records, no points in the first release. Per published
 * shift a person was sent:
 *   late             first clock in after shift start + late grace. `minutes` = how late.
 *   early_out        last clock out before shift end - early out grace. `minutes` = how early.
 *   no_call_no_show  no clock in by the shift end, no approved time off covering it, no called out.
 *   called_out       typed by a supervisor, or by the person before the shift (never found here).
 * Approved time off covering the shift means no event at all. Minutes are whole minutes, cut down
 * (6 minutes 59 seconds late is 6), and an event needs more whole minutes than the grace: with a
 * 5 minute grace, 5:59 late is on time and 6:00 late is late. Grace windows never change pay (4.3).
 * Pure module: no database, no clock (the caller passes `now`).
 */

export const ATTENDANCE_KINDS = ['late', 'early_out', 'no_call_no_show', 'called_out'] as const;
export type AttendanceKind = (typeof ATTENDANCE_KINDS)[number];
/** The kinds the engine finds by itself. */
export type AutoAttendanceKind = Exclude<AttendanceKind, 'called_out'>;

export const ATTENDANCE_LABELS: Readonly<Record<AttendanceKind, string>> = {
  late: 'Late',
  early_out: 'Left early',
  no_call_no_show: 'No call, no show',
  called_out: 'Called out',
};

export const ATTENDANCE_TONE: Readonly<Record<AttendanceKind, 'warning' | 'danger' | 'neutral' | 'info'>> = {
  late: 'warning',
  early_out: 'warning',
  no_call_no_show: 'danger',
  called_out: 'info',
};

/** What a clock in or out may be from the shift and still count for it (split shifts, early arrivals). */
export const MATCH_WINDOW_MINUTES = 240;

export interface AttendanceShift {
  readonly startAt: Date;
  readonly endAt: Date;
}

export interface AttendancePunch {
  readonly kind: 'in' | 'out' | 'break_start' | 'break_end' | 'switch';
  readonly at: Date;
}

export interface AttendanceInput {
  readonly shift: AttendanceShift;
  /** The person's live punches around the shift (any site). */
  readonly punches: readonly AttendancePunch[];
  readonly lateGraceMinutes: number;
  readonly earlyOutGraceMinutes: number;
  /** Approved time off covers this shift's day. */
  readonly timeOff: boolean;
  /** A called out row exists for this shift. */
  readonly calledOut: boolean;
  readonly now: Date;
}

export interface FoundEvent {
  readonly kind: AutoAttendanceKind;
  readonly minutes: number | null;
}

const MINUTE = 60_000;

/** Whole minutes from a to b, cut down; never below zero. */
export function wholeMinutes(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / MINUTE));
}

/** The events one shift gives, in a fixed order (late, early out, no call no show). */
export function detectAttendance(input: AttendanceInput): FoundEvent[] {
  if (input.timeOff) return [];
  const start = input.shift.startAt.getTime();
  const end = input.shift.endAt.getTime();
  const window = MATCH_WINDOW_MINUTES * MINUTE;
  const sorted = [...input.punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const ins = sorted.filter(
    (punch) => punch.kind === 'in' && punch.at.getTime() >= start - window && punch.at.getTime() <= end,
  );
  const out: FoundEvent[] = [];
  if (ins.length === 0) {
    if (input.now.getTime() >= end && !input.calledOut) out.push({ kind: 'no_call_no_show', minutes: null });
    return out;
  }
  const firstIn = ins[0]!;
  const lateBy = wholeMinutes(input.shift.startAt, firstIn.at);
  if (lateBy > input.lateGraceMinutes) out.push({ kind: 'late', minutes: lateBy });
  // The last punch of the day around this shift: an out before the end, with no later clock in.
  const around = sorted.filter(
    (punch) => punch.at.getTime() >= firstIn.at.getTime() && punch.at.getTime() <= end + window,
  );
  const last = around.at(-1);
  if (last && last.kind === 'out' && last.at.getTime() < end) {
    const earlyBy = wholeMinutes(last.at, input.shift.endAt);
    if (earlyBy > input.earlyOutGraceMinutes) out.push({ kind: 'early_out', minutes: earlyBy });
  }
  return out;
}

/** True when a time off day covers a work date. */
export function coversDate(days: readonly { readonly date: string }[], workDate: string): boolean {
  return days.some((day) => day.date === workDate);
}

/** "12 minutes late", "Left 45 minutes early", "No call, no show", "Called out". */
export function describeEvent(kind: AttendanceKind, minutes: number | null): string {
  const m = minutes ?? 0;
  if (kind === 'late') return `${m} ${m === 1 ? 'minute' : 'minutes'} late`;
  if (kind === 'early_out') return `Left ${m} ${m === 1 ? 'minute' : 'minutes'} early`;
  return ATTENDANCE_LABELS[kind];
}

/** Counts per kind for a list of events (excused and voided events are left out). */
export function countEvents(
  events: readonly { readonly kind: AttendanceKind; readonly excused: boolean; readonly voided: boolean }[],
): Record<AttendanceKind, number> {
  const counts: Record<AttendanceKind, number> = { late: 0, early_out: 0, no_call_no_show: 0, called_out: 0 };
  for (const event of events) if (!event.excused && !event.voided) counts[event.kind] += 1;
  return counts;
}
