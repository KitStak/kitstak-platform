/**
 * Small helpers shared by the Phase 8 reads: the hours rule of Crew (SPEC 4.1: minutes become
 * hundredths of an hour once per person, day and bucket, `divRound(minutes * 100, 60)`), date checks
 * and the "not available" answers. Pure: no database.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { CrewUnavailable } from './types';

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const NOT_INSTALLED: CrewUnavailable = { available: false, reason: 'not_installed' };
export const BAD_INPUT: CrewUnavailable = { available: false, reason: 'bad_input' };
export const FAILED: CrewUnavailable = { available: false, reason: 'failed' };

/** Integer division rounded half away from zero (the Crew and Pulse `divRound`). */
export function divRoundInt(n: number, d: number): number {
  const q = Math.floor((2 * Math.abs(n) + d) / (2 * d));
  return n < 0 ? -q : q;
}

/** Whole minutes as hundredths of an hour, converted once. */
export const minutesToHours100 = (minutes: number): number =>
  divRoundInt(Math.trunc(Number(minutes) || 0) * 100, 60);

/** `850` as `"8.50"`. */
export function hours100Text(hundredths: number): string {
  const sign = hundredths < 0 ? '-' : '';
  const value = Math.abs(Math.trunc(hundredths));
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/** Whole days between two ISO dates (b minus a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function addDaysIso(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A display name the way Crew prints it: preferred or first name, then last name. */
export function personName(row: {
  readonly first_name: string;
  readonly last_name: string;
  readonly preferred_name: string | null;
}): string {
  return `${row.preferred_name?.trim() || row.first_name} ${row.last_name}`.trim();
}

/** `in (...)` over bound values. */
export const inList = (values: readonly string[]): SQL =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

/** Clean, unique text ids (up to `max`). */
export function cleanIds(values: readonly unknown[] | undefined, max = 500): string[] {
  if (!values) return [];
  return [
    ...new Set(
      values.filter(
        (value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 120,
      ),
    ),
  ].slice(0, max);
}

/** Postgres `timestamptz` from node-postgres (Date) or postgres-js (string) as ISO text. */
export function isoOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}
