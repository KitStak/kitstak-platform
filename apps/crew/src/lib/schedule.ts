/**
 * Schedule rules (docs/crew/SPEC.md 4, 5.3 and 6.1 `/schedule`), pure so the server, the grid and
 * the tests share them: shift times from a template, paid minutes, overlap and weekly hours
 * warnings, open slots, and the per person publish snapshot that makes notices go once per publish.
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
import { addDays } from './dates';
import { parseClock, weekdayOf, zonedToUtc } from './time/zone';

/** The longest a shift may be (SPEC 5.3). */
export const MAX_SHIFT_MINUTES = 24 * 60;
/** Weekly scheduled minutes that warn when no labor rule says otherwise (40 hours). */
export const DEFAULT_WEEKLY_LIMIT_MINUTES = 2400;

export const WARNING_KINDS = [
  'overlap',
  'over_hours',
  'not_active',
  'not_started',
  'ended',
  'not_cleared',
  'time_off',
  'unavailable',
] as const;
export type WarningKind = (typeof WARNING_KINDS)[number];

export interface ScheduleWarning {
  readonly kind: WarningKind;
  readonly text: string;
}

/**
 * Warnings that need a typed reason before the person is put on the shift anyway (SPEC 4.10:
 * certifications and skills arrive in Phase 6, time off in Phase 5; the hook is wired now).
 */
export const NEEDS_REASON: ReadonlySet<WarningKind> = new Set<WarningKind>([
  'not_cleared',
  'time_off',
  'unavailable',
]);

export function needsReason(warnings: readonly ScheduleWarning[]): boolean {
  return warnings.some((warning) => NEEDS_REASON.has(warning.kind));
}

/** A typed override reason: at least 3 characters once trimmed (the database CHECK). */
export function isReason(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length >= 3;
}

export interface ShiftTimes {
  readonly startAt: Date;
  readonly endAt: Date;
}

/** A template's start and end on a work date, in the site zone. An end at or before the start is the next day. */
export function shiftTimes(
  workDate: string,
  startTime: string,
  endTime: string,
  timeZone: string,
): ShiftTimes {
  const start = parseClock(startTime);
  const end = parseClock(endTime);
  if (start === null || end === null) throw new Error('A shift needs a start and an end time.');
  const endDate = end <= start ? addDays(workDate, 1) : workDate;
  return {
    startAt: zonedToUtc(workDate, startTime, timeZone),
    endAt: zonedToUtc(endDate, endTime, timeZone),
  };
}

/** Minutes between two instants. */
export function spanMinutes(startAt: Date, endAt: Date): number {
  return Math.round((endAt.getTime() - startAt.getTime()) / 60_000);
}

/** Paid minutes of a shift: the span minus the unpaid break, never below zero. */
export function paidMinutes(startAt: Date, endAt: Date, unpaidBreakMinutes: number): number {
  return Math.max(0, spanMinutes(startAt, endAt) - unpaidBreakMinutes);
}

/** Minutes as hours on screen, two decimals (`8.00`). */
export function hoursLabel(minutes: number): string {
  return (Math.round((minutes * 100) / 60) / 100).toFixed(2);
}

/** Two shifts overlap when one starts before the other ends. Touching ends do not overlap. */
export function overlaps(a: ShiftTimes, b: ShiftTimes): boolean {
  return a.startAt.getTime() < b.endAt.getTime() && b.startAt.getTime() < a.endAt.getTime();
}

/** Open slots on a shift: headcount minus the people on it, never below zero. */
export function openSlots(headcount: number, assigned: number): number {
  return Math.max(0, headcount - assigned);
}

/** The template days that fall in a week, as dates. */
export function templateDates(weekStart: string, weekdays: readonly number[]): string[] {
  const days = new Set(weekdays);
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)).filter((date) =>
    days.has(weekdayOf(date)),
  );
}

/** What the warnings need to know about the person. */
export interface PersonFacts {
  readonly status: 'active' | 'on_leave' | 'ended' | string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** One shift of the person, for overlap and hours. */
export interface PersonShift extends ShiftTimes {
  readonly shiftId: string;
  readonly workDate: string;
  readonly unpaidBreakMinutes: number;
  /** True when it falls in the same site week as the target (counts toward weekly hours). */
  readonly inWeek: boolean;
}

export interface WarningInput {
  readonly target: PersonShift;
  /** The person's other live shifts around the target (not the target itself). */
  readonly others: readonly PersonShift[];
  readonly person: PersonFacts;
  readonly weeklyLimitMinutes?: number;
  /** Certification and skill warnings (Phase 6). Empty until then. */
  readonly clearance?: readonly ScheduleWarning[];
  /** Approved time off on the date (Phase 5). Empty until then. */
  readonly timeOff?: readonly ScheduleWarning[];
  /** Outside the hours the person said they can work (polish round 3). */
  readonly availability?: readonly ScheduleWarning[];
}

/** Every warning for putting a person on a shift (SPEC 6.1: time off, over 40 hours, overlapping, not cleared, ended person). */
export function assignmentWarnings(input: WarningInput): ScheduleWarning[] {
  const out: ScheduleWarning[] = [];
  const { target, person } = input;
  if (person.status === 'ended' || (person.endDate && person.endDate < target.workDate))
    out.push({ kind: 'ended', text: 'This person has ended by this date.' });
  else if (person.status === 'on_leave') out.push({ kind: 'not_active', text: 'This person is on leave.' });
  if (person.startDate && person.startDate > target.workDate)
    out.push({ kind: 'not_started', text: 'This person has not started by this date.' });
  if (input.others.some((other) => overlaps(other, target)))
    out.push({ kind: 'overlap', text: 'This shift overlaps another shift for this person.' });
  const limit = input.weeklyLimitMinutes ?? DEFAULT_WEEKLY_LIMIT_MINUTES;
  const week = [...input.others.filter((other) => other.inWeek), target].reduce(
    (sum, shift) => sum + paidMinutes(shift.startAt, shift.endAt, shift.unpaidBreakMinutes),
    0,
  );
  if (week > limit)
    out.push({
      kind: 'over_hours',
      text: `Over ${hoursLabel(limit).replace(/\.00$/, '')} hours this week (${hoursLabel(week)} scheduled).`,
    });
  out.push(...(input.clearance ?? []), ...(input.timeOff ?? []), ...(input.availability ?? []));
  return out;
}

/* Publish snapshot ------------------------------------------------------------------------------ */

/** One shift a person was sent, as it reads to them. */
export interface SnapshotShift {
  readonly shiftId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly areaId: string | null;
}

/** FNV-1a, 32 bits, as 8 hex characters. Not for security: a change detector. */
function fnv1a(text: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** A stable hash of a person's shifts in a week (order does not matter). */
export function shiftsHash(shifts: readonly SnapshotShift[]): string {
  const text = shifts
    .map((shift) => `${shift.shiftId}|${shift.startAt}|${shift.endAt}|${shift.areaId ?? ''}`)
    .sort()
    .join('\n');
  return `${fnv1a(text)}${fnv1a(text, 0x01000193)}`;
}

/** Per person id, the hash of what they would be sent now. People with no shifts are left out. */
export function buildSnapshot(
  byPerson: ReadonlyMap<string, readonly SnapshotShift[]>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [personId, shifts] of byPerson) if (shifts.length > 0) out[personId] = shiftsHash(shifts);
  return out;
}

/**
 * The people a publish must tell: their shifts were added, changed or taken away since the last
 * publish. An unchanged week tells nobody, which is what makes notices go once per publish.
 */
export function changedPeople(
  previous: Readonly<Record<string, string>>,
  next: Readonly<Record<string, string>>,
): { readonly changed: string[]; readonly removed: string[] } {
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [personId, hash] of Object.entries(next))
    if (previous[personId] !== hash) changed.push(personId);
  for (const personId of Object.keys(previous)) if (!(personId in next)) removed.push(personId);
  return { changed: changed.sort(), removed: removed.sort() };
}

/* Requests --------------------------------------------------------------------------------------- */

export const REQUEST_KINDS = ['pickup', 'swap', 'drop'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_STATUSES = ['pending', 'approved', 'declined', 'cancelled', 'expired'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_LABELS: Readonly<Record<RequestKind, string>> = {
  pickup: 'Pick up',
  swap: 'Swap',
  drop: 'Drop',
};
export const REQUEST_STATUS_LABELS: Readonly<Record<RequestStatus, string>> = {
  pending: 'Waiting',
  approved: 'Approved',
  declined: 'Declined',
  cancelled: 'Cancelled',
  expired: 'Ended, the shift started',
};

/** A request ends on its own when its shift starts (SPEC 5.3). */
export function requestExpired(shiftStartAt: Date, now: Date = new Date()): boolean {
  return shiftStartAt.getTime() <= now.getTime();
}
