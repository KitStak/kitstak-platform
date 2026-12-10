/**
 * Site time zone math (docs/crew/SPEC.md 2 and 4.1), written in house over Intl.DateTimeFormat.
 * Every local time in Crew goes through here: a site's wall clock time to a real instant, an instant
 * to the site's date and clock, and the site week that holds a date. Pure module, safe in the browser.
 *
 * Phase 2 needs the conversions for shift times; Phase 3 adds the work date rules of the clock.
 */
import { addDays, isRealDate } from '../dates';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

export interface WallClock {
  readonly date: string;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

/** The site's calendar date and clock at an instant. */
export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = formatter(timeZone).formatToParts(instant);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0');
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return {
    date: `${pad(get('year'), 4)}-${pad(get('month'))}-${pad(get('day'))}`,
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** Minutes the zone is ahead of UTC at an instant (New York in winter: -300). */
export function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const [y, m, d] = wall.date.split('-').map(Number) as [number, number, number];
  const asUtc = Date.UTC(y, m - 1, d, wall.hour, wall.minute, wall.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** `06:00` or `06:00:00` as minutes after midnight, or null. */
export function parseClock(value: string): number | null {
  const match = TIME_RE.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? '0');
  if (hour > 23 || minute > 59 || second > 59) return null;
  return hour * 60 + minute;
}

/**
 * The instant a site's wall clock shows `time` on `date`. A time that does not exist (the hour
 * skipped when clocks spring forward) lands just after the gap; a time that happens twice (the hour
 * repeated in the fall) takes the first one.
 */
export function zonedToUtc(date: string, time: string, timeZone: string): Date {
  if (!isRealDate(date)) throw new Error(`Not a date: ${date}`);
  const minutes = parseClock(time);
  if (minutes === null) throw new Error(`Not a time: ${time}`);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wanted = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  // Two passes settle the offset for every zone with whole minute offsets.
  const first = wanted - zoneOffsetMinutes(new Date(wanted), timeZone) * 60_000;
  const second = wanted - zoneOffsetMinutes(new Date(first), timeZone) * 60_000;
  if (second === first) {
    // In a repeated hour both offsets fit: prefer the earlier instant.
    const earlier = wanted - zoneOffsetMinutes(new Date(first - 3_600_000), timeZone) * 60_000;
    if (earlier < first && wallClock(new Date(earlier), timeZone).hour === Math.floor(minutes / 60))
      return new Date(earlier);
    return new Date(first);
  }
  const shows = (instant: number) => {
    const wall = wallClock(new Date(instant), timeZone);
    return wall.date === date && wall.hour * 60 + wall.minute === minutes;
  };
  if (shows(second)) return new Date(second);
  if (shows(first)) return new Date(first);
  // A skipped time: land just after the gap.
  return new Date(Math.max(first, second));
}

/** 0 = Sunday to 6 = Saturday for a `YYYY-MM-DD` date. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The first day of the site week that holds `date` (SPEC 4.2: `week_start` per site, 0 = Sunday). */
export function weekStartOf(date: string, weekStart: number): string {
  const back = (weekdayOf(date) - weekStart + 7) % 7;
  return addDays(date, -back);
}

/** The seven dates of the week that starts on `weekStart`. */
export function weekDates(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
}

/** `6:00 AM` for an instant in the site zone. */
export function formatClock(instant: Date | string, timeZone: string): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);
}

/** `06:00:00` as `6:00 AM`. */
export function formatTimeOfDay(time: string): string {
  const minutes = parseClock(time);
  if (minutes === null) return time;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const suffix = hour < 12 ? 'AM' : 'PM';
  const shown = hour % 12 === 0 ? 12 : hour % 12;
  return `${shown}:${String(minute).padStart(2, '0')} ${suffix}`;
}
