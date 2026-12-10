/**
 * Plain `YYYY-MM-DD` dates (docs/ledger/SPEC.md 4.2). Work dates never carry a time of day, so the
 * math here is done on the calendar numbers in UTC and never moves a day across a time zone.
 * "Today" is today in the org's time zone (`settings.timezone`). Pure, safe in the browser.
 */
const ISO_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** True for a real calendar date written `YYYY-MM-DD` (2026-02-30 is false). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_RE.exec(value);
  if (!match) return false;
  return Number(match[3]) <= daysInMonth(Number(match[1]), Number(match[2]));
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parts(iso: string): { year: number; month: number; day: number } {
  if (!isIsoDate(iso)) throw new RangeError(`Not a YYYY-MM-DD date: ${iso}`);
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)), day: Number(iso.slice(8, 10)) };
}

export function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Today in a time zone, as `YYYY-MM-DD`. A zone the runtime does not know falls back to UTC. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  try {
    const text = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    if (isIsoDate(text)) return text;
  } catch {
    // An unknown zone: use UTC below.
  }
  return now.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const { year, month, day } = parts(iso);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return isoOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Whole days from `from` to `to` (date subtraction, no time of day). */
export function daysBetween(from: string, to: string): number {
  const a = parts(from);
  const b = parts(to);
  return Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000,
  );
}

/** The same day `months` later, clamped to that month's last day (Jan 31 plus 1 is Feb 28). */
export function addMonthsClamped(iso: string, months: number): string {
  const { year, month, day } = parts(iso);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return isoOf(nextYear, nextMonth, Math.min(day, daysInMonth(nextYear, nextMonth)));
}

/** Day of the week, 0 Sunday to 6 Saturday. */
export function weekdayOf(iso: string): number {
  const { year, month, day } = parts(iso);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** `2026-10` from a date. */
export const monthOf = (iso: string): string => iso.slice(0, 7);

/** `Nov 27, 2026`. */
export function formatIsoDate(iso: string | null | undefined): string {
  if (!iso || !isIsoDate(iso)) return '';
  const { year, month, day } = parts(iso);
  return `${MONTHS_SHORT[month - 1]} ${day}, ${year}`;
}

/** The hour now in a time zone, 0 to 23. A zone the runtime does not know falls back to UTC. */
export function hourInZone(timeZone: string, now: Date = new Date()): number {
  try {
    const text = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(
      now,
    );
    const hour = Number(text);
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23) return hour;
  } catch {
    // An unknown zone: use UTC below.
  }
  return now.getUTCHours();
}
