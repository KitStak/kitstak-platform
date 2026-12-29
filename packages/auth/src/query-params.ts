import { boolParam } from './request-guards';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A day of the calendar. JavaScript reads February 30 as March 2, and Postgres refuses it. */
function isCalendarDay(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

// Keep the consuming app's error class so its route wrapper still recognizes validation failures.
export function queryParams(invalid: (message: string, fields: Record<string, string>) => Error) {
  const bad = (name: string, what: string): Error =>
    invalid(`The "${name}" filter must be ${what}.`, { [name]: `Must be ${what}.` });

  /** A trimmed string, or null when missing or empty. */
  function str(sp: URLSearchParams, name: string): string | null {
    const value = sp.get(name)?.trim();
    return value ? value : null;
  }

  function dateParam(sp: URLSearchParams, name: string): string | null {
    const value = str(sp, name);
    if (value === null) return null;
    if (!isCalendarDay(value)) throw bad(name, 'a date like 2026-11-17');
    return value;
  }

  function uuidParam(sp: URLSearchParams, name: string): string | null {
    const value = str(sp, name);
    if (value === null) return null;
    if (!UUID_RE.test(value)) throw bad(name, 'a valid id');
    return value;
  }

  function intParam(sp: URLSearchParams, name: string, fallback: number, max: number): number {
    const value = str(sp, name);
    if (value === null) return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) throw bad(name, 'a whole number');
    return Math.min(n, max);
  }

  /** One of `allowed`, or null when missing. */
  function oneOf<T extends string>(sp: URLSearchParams, name: string, allowed: readonly T[]): T | null {
    const value = str(sp, name);
    if (value === null) return null;
    if (!(allowed as readonly string[]).includes(value)) throw bad(name, `one of: ${allowed.join(', ')}`);
    return value as T;
  }

  /** A comma list where every part is one of `allowed`. */
  function listOf<T extends string>(sp: URLSearchParams, name: string, allowed: readonly T[]): T[] {
    const value = str(sp, name);
    if (value === null) return [];
    const parts = value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const part of parts)
      if (!(allowed as readonly string[]).includes(part))
        throw bad(name, `a comma list of: ${allowed.join(', ')}`);
    return parts as T[];
  }

  function flag(sp: URLSearchParams, name: string): boolean {
    return boolParam(sp.get(name), false);
  }

  /** `from` and `to`, defaulting to the first day of this month through today (UTC). */
  function rangeParams(sp: URLSearchParams): { from: string; to: string } {
    const today = new Date().toISOString().slice(0, 10);
    const from = dateParam(sp, 'from') ?? `${today.slice(0, 7)}-01`;
    const to = dateParam(sp, 'to') ?? today;
    if (to < from)
      throw invalid('The end day is before the start day.', {
        to: 'Must be on or after the start day.',
      });
    return { from, to };
  }

  return { str, dateParam, uuidParam, intParam, oneOf, listOf, flag, rangeParams };
}
