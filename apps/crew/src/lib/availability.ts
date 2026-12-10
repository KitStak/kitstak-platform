/**
 * When a person can work (migration 0011), pure so the schedule warnings, the one click fill, the
 * picker and the editor share one reading. Weekday 0 is Sunday. Minutes are after midnight in the
 * site's zone. A person who gave nothing is free; after `until` the pattern no longer holds.
 *
 * Copy rule: plain 8th grade words, never an em dash, en dash or double dash.
 */
import { weekdayOf } from './time/zone';

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface AvailabilityDay {
  readonly weekday: number;
  readonly available: boolean;
  readonly fromMinute: number | null;
  readonly toMinute: number | null;
}

export interface Availability {
  readonly days: readonly AvailabilityDay[];
  readonly until: string | null;
}

/** "6:00 AM" from 360; 1440 reads as "midnight". */
export function minuteLabel(minute: number): string {
  if (minute >= 1440) return 'midnight';
  const hour = Math.floor(minute / 60);
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${shown}:${String(minute % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** One day in words: "Monday any time", "Tuesday 6:00 AM to 2:00 PM", "Saturday off". */
export function dayLabel(day: AvailabilityDay): string {
  const name = WEEKDAY_NAMES[day.weekday] ?? 'That day';
  if (!day.available) return `${name} off`;
  if (day.fromMinute === null || day.toMinute === null) return `${name} any time`;
  return `${name} ${minuteLabel(day.fromMinute)} to ${minuteLabel(day.toMinute)}`;
}

/** Does the pattern hold on this date? Empty, or past its last day, means no. */
export function patternHolds(availability: Availability | null | undefined, workDate: string): boolean {
  if (!availability || availability.days.length === 0) return false;
  return !availability.until || workDate <= availability.until;
}

/**
 * Why a shift is outside what the person gave, or null when it fits (or they gave nothing).
 * `startMinute` and `endMinute` are the shift's local minutes on its work date (end may pass 1440).
 */
export function availabilityProblem(
  availability: Availability | null | undefined,
  workDate: string,
  startMinute: number,
  endMinute: number,
): string | null {
  if (!patternHolds(availability, workDate)) return null;
  const weekday = weekdayOf(workDate);
  const day = availability!.days.find((entry) => entry.weekday === weekday);
  const name = WEEKDAY_NAMES[weekday]!;
  if (!day) return `Did not say they can work ${name}s.`;
  if (!day.available) return `Cannot work ${name}s.`;
  if (day.fromMinute === null || day.toMinute === null) return null;
  if (startMinute >= day.fromMinute && endMinute <= day.toMinute) return null;
  return `Can work ${name}s ${minuteLabel(day.fromMinute)} to ${minuteLabel(day.toMinute)} only.`;
}

/** Short summary for a list: "Mon to Fri any time, Sat off" style, one entry per day given. */
export function availabilitySummary(availability: Availability | null | undefined): string {
  if (!availability || availability.days.length === 0) return 'Free any time (nothing given)';
  const sorted = [...availability.days].sort((a, b) => a.weekday - b.weekday);
  const text = sorted.map(dayLabel).join(', ');
  return availability.until ? `${text}. Until ${availability.until}` : text;
}
