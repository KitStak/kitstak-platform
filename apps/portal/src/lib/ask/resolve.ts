/**
 * Small rules the question endpoint decides by: which record a typed name means, and what day it
 * is for the organization. Pure, so each can be tested without a database.
 */
import type { Day } from './period';

export interface NamedRow {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
}

export type Picked<T> =
  | { readonly kind: 'none' }
  | { readonly kind: 'one'; readonly row: T }
  | { readonly kind: 'many'; readonly rows: readonly T[] };

/**
 * The record a typed name means, from the rows the search found for it. One row is the answer. Of
 * several, the one whose name or code is exactly what was typed is. Otherwise the person chooses:
 * the box never guesses between two customers, because the answer is money.
 */
export function pickByName<T extends NamedRow>(rows: readonly T[], typed: string): Picked<T> {
  if (rows.length === 0) return { kind: 'none' };
  if (rows.length === 1) return { kind: 'one', row: rows[0]! };
  const wanted = typed.trim().toLowerCase();
  const exact = rows.filter(
    (row) => row.name.trim().toLowerCase() === wanted || row.code?.trim().toLowerCase() === wanted,
  );
  return exact.length === 1 ? { kind: 'one', row: exact[0]! } : { kind: 'many', rows };
}

/** The calendar day in a time zone ("America/Chicago"). null when the zone is not a real one. */
export function todayInZone(timeZone: string, now: Date = new Date()): Day | null {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
    const day: Day = { year: read('year'), month: read('month'), day: read('day') };
    return Number.isInteger(day.year) && Number.isInteger(day.month) && Number.isInteger(day.day)
      ? day
      : null;
  } catch {
    return null;
  }
}
