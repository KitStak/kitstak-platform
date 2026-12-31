/**
 * The hours of one site and week, as stored (docs/crew/SPEC.md 4.6): the time days of the site and
 * week, their hash, and the approval row. Shared by the timesheet, approve and reopen, the payroll
 * export and the seed. Not an entry point: callers check the role first.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { user } from '@kitstak/db/schema';
import type { Executor } from '@/server/db';
import { timeDays, weekApprovals } from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { hoursHashInput, type HoursDay } from '@/lib/time/hours';

export type TimeDayRecord = typeof timeDays.$inferSelect;
export type WeekApprovalRecord = typeof weekApprovals.$inferSelect;

export interface SiteWeekDay extends HoursDay {
  readonly exceptions: readonly string[];
}

export const toHoursDay = (row: TimeDayRecord): SiteWeekDay => ({
  personId: row.personId,
  siteId: row.siteId,
  weekStart: row.weekStart,
  workDate: row.workDate,
  workedMinutes: row.workedMinutes,
  regularMinutes: row.regularMinutes,
  otMinutes: row.otMinutes,
  dtMinutes: row.dtMinutes,
  unpaidBreakMinutes: row.unpaidBreakMinutes,
  timeOffMinutes: row.timeOffMinutes ?? {},
  firstIn: row.firstIn,
  lastOut: row.lastOut,
  exceptions: row.exceptions,
});

/** Every time day of a site and week (the days a person worked at that site, in their overtime week). */
export async function siteWeekDays(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<SiteWeekDay[]> {
  const rows = await executor
    .select()
    .from(timeDays)
    .where(and(eq(timeDays.orgId, orgId), eq(timeDays.siteId, siteId), eq(timeDays.weekStart, weekStart)));
  return rows.map(toHoursDay);
}

/**
 * Holds back an approval of these weeks until the caller's transaction ends, and waits for one that is running
 * (Crew 0026). Take it before checking for an approval, and before any write.
 */
export async function lockWeekHours(tx: Executor, orgId: string, weeks: readonly string[]): Promise<void> {
  for (const week of [...new Set(weeks)].sort())
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(crew.week_hours_key(${orgId}::uuid, ${week}::date))`,
    );
}

/**
 * Holds back every approval of the organization until the caller's transaction ends, for a save that changes the
 * labor rules of many weeks. Take it before the first write.
 */
export async function lockAllApprovals(tx: Executor, orgId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`crew-rules:${orgId}`}))`);
}

/**
 * Waits for every approval and rule save of the organization, and holds back the next ones, for a save that removes
 * a site (F-189). Take it before any other lock.
 */
export async function lockRulesAndApprovals(tx: Executor, orgId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-rules:${orgId}`}))`);
}

/** How far back `waitForHoursBeingSaved` looks: two years, so one call never holds thousands of locks. */
const WAIT_WEEKS = 104;

/**
 * Waits until every punch, fix and time off of these weeks that is being saved right now is done (F-187). Run it in a
 * transaction of its own that ends at once: the locks are the ones of an approval, so new punches wait while it holds
 * them. Both weeks start on the same weekday.
 */
export async function waitForHoursBeingSaved(
  tx: Executor,
  orgId: string,
  fromWeek: string,
  throughWeek: string,
): Promise<void> {
  const oldest = addDays(throughWeek, -7 * WAIT_WEEKS);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-rules:${orgId}`}))`);
  await tx.execute(sql`
    SELECT pg_advisory_xact_lock(crew.week_hours_key(${orgId}::uuid, week::date))
    FROM generate_series(${fromWeek > oldest ? fromWeek : oldest}::date, ${throughWeek}::date, interval '7 days') AS week`);
}

/**
 * The approval side: waits for every running rule save and every change of the week's hours, and holds back
 * the next ones. Rules first, then hours: the order of Crew 0026, which keeps the two from deadlocking.
 */
export async function lockApproval(tx: Executor, orgId: string, weekStart: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-rules:${orgId}`}))`);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(crew.week_hours_key(${orgId}::uuid, ${weekStart}::date))`,
  );
}

/** sha256 of the canonical text of the days (src/lib/time/hours.ts `hoursHashInput`). */
export function hoursHash(days: readonly SiteWeekDay[]): string {
  return createHash('sha256').update(hoursHashInput(days)).digest('hex');
}

export async function approvalRow(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<WeekApprovalRecord | null> {
  const [row] = await executor
    .select()
    .from(weekApprovals)
    .where(
      and(
        eq(weekApprovals.orgId, orgId),
        eq(weekApprovals.siteId, siteId),
        eq(weekApprovals.weekStart, weekStart),
      ),
    );
  return row ?? null;
}

/** Names of logins, for "approved by". A deleted login reads as "A former member". */
export async function userNames(
  executor: Executor,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
  if (wanted.length === 0) return new Map();
  const rows = await executor
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export const nameOr = (
  names: ReadonlyMap<string, string>,
  id: string | null | undefined,
  fallback = 'A former member',
): string => (id ? (names.get(id) ?? fallback) : fallback);
