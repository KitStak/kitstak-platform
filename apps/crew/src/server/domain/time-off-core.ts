/**
 * Time off plumbing shared by requests, balances, time cards and the schedule (docs/crew/SPEC.md 4.8):
 * the org's types (Paid time off, Sick and Unpaid made on first use), which days a request uses from the
 * person's schedule, balances from the ledger, the approved week check, and what must be rebuilt after
 * a request is approved or cancelled (time cards of each week it touches, attendance of each past day).
 * Not an entry point: callers check the role first.
 */
import 'server-only';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  people,
  sites,
  timeOffLedger,
  timeOffRequests,
  timeOffTypes,
  weekApprovals,
} from '@/server/db/schema';
import { addDays } from '@/lib/dates';
import { paidMinutes } from '@/lib/schedule';
import { DEFAULT_TIME_OFF_TYPES, planTimeOffDays, type PlannedDay } from '@/lib/time-off';
import { weekStartOf } from '@/lib/time/zone';
import { recomputePersonDays, rangeDates } from './attendance-engine';
import { personShifts } from './schedule-core';
import { rebuildTimeCards } from './time-cards';
import { lockWeekHours } from './week-hours';

export type TimeOffTypeRecord = typeof timeOffTypes.$inferSelect;
export type TimeOffRequestRecord = typeof timeOffRequests.$inferSelect;

/** The org's live types, in list order. Makes the three defaults the first time. */
export async function ensureTimeOffTypes(executor: Executor, orgId: string): Promise<TimeOffTypeRecord[]> {
  const found = await executor
    .select()
    .from(timeOffTypes)
    .where(and(eq(timeOffTypes.orgId, orgId), isNull(timeOffTypes.deletedAt)))
    .orderBy(asc(timeOffTypes.position), asc(timeOffTypes.name));
  if (found.length > 0) return found;
  const [anyRow] = await executor
    .select({ id: timeOffTypes.id })
    .from(timeOffTypes)
    .where(eq(timeOffTypes.orgId, orgId))
    .limit(1);
  if (anyRow) return [];
  await executor
    .insert(timeOffTypes)
    .values(
      DEFAULT_TIME_OFF_TYPES.map((type, index) => ({
        orgId,
        code: type.code,
        name: type.name,
        paid: type.paid,
        usesBalance: type.usesBalance,
        color: type.color,
        position: index,
      })),
    )
    .onConflictDoNothing();
  return executor
    .select()
    .from(timeOffTypes)
    .where(and(eq(timeOffTypes.orgId, orgId), isNull(timeOffTypes.deletedAt)))
    .orderBy(asc(timeOffTypes.position), asc(timeOffTypes.name));
}

/** Codes of the paid types: one `<code>_hours` column each in the payroll file and on the timesheet. */
export async function paidTypeCodes(executor: Executor, orgId: string): Promise<string[]> {
  const rows = await executor
    .select({ code: timeOffTypes.code })
    .from(timeOffTypes)
    .where(and(eq(timeOffTypes.orgId, orgId), eq(timeOffTypes.paid, true)))
    .orderBy(asc(timeOffTypes.position), asc(timeOffTypes.code));
  return [...new Set(rows.map((row) => row.code))];
}

export interface PersonBasis {
  readonly id: string;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly preferredName: string | null;
  readonly number: string;
  readonly homeSiteId: string;
  readonly siteName: string;
  readonly timezone: string;
  readonly siteWeekStart: number;
  readonly userId: string | null;
  readonly status: string;
}

export async function personBasis(
  executor: Executor,
  orgId: string,
  personId: string,
): Promise<PersonBasis | null> {
  const [row] = await executor
    .select({
      id: people.id,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      number: people.number,
      homeSiteId: people.homeSiteId,
      siteName: sites.name,
      timezone: sites.timezone,
      siteWeekStart: sites.weekStart,
      userId: people.userId,
      status: people.status,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(and(eq(people.orgId, orgId), eq(people.id, personId), isNull(people.deletedAt)));
  if (!row) return null;
  return { ...row, name: `${row.preferredName?.trim() || row.firstName} ${row.lastName}`.trim() };
}

/** The work days a request uses, from the person's shifts (draft or published) around the range. */
export async function planDaysFor(
  executor: Executor,
  orgId: string,
  person: PersonBasis,
  input: { readonly startDate: string; readonly endDate: string; readonly minutesPerDay: number | null },
): Promise<PlannedDay[]> {
  const from = weekStartOf(input.startDate, person.siteWeekStart);
  const to = addDays(weekStartOf(input.endDate, person.siteWeekStart), 7);
  const shifts = await personShifts(executor, orgId, [person.id], from, to);
  return planTimeOffDays({
    startDate: input.startDate,
    endDate: input.endDate,
    minutesPerDay: input.minutesPerDay,
    shifts: shifts.map((shift) => ({
      date: shift.workDate,
      paidMinutes: paidMinutes(shift.startAt, shift.endAt, shift.unpaidBreakMinutes),
    })),
    siteWeekStart: person.siteWeekStart,
  });
}

/** Shift assignments a request's dates would clear: today and later only (the past already happened). */
export async function shiftsToClear(
  executor: Executor,
  orgId: string,
  person: PersonBasis,
  startDate: string,
  endDate: string,
  today: string,
) {
  const from = startDate > today ? startDate : today;
  if (from > endDate) return [];
  return personShifts(executor, orgId, [person.id], from, addDays(endDate, 1));
}

/** Balance minutes per type for people. */
export async function balancesFor(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (personIds.length === 0) return out;
  const rows = await executor
    .select({
      personId: timeOffLedger.personId,
      typeId: timeOffLedger.typeId,
      minutes: sql<number>`sum(${timeOffLedger.minutes})::int`,
    })
    .from(timeOffLedger)
    .where(and(eq(timeOffLedger.orgId, orgId), inArray(timeOffLedger.personId, [...personIds])))
    .groupBy(timeOffLedger.personId, timeOffLedger.typeId);
  for (const row of rows) {
    const map = out.get(row.personId) ?? new Map<string, number>();
    map.set(row.typeId, Number(row.minutes));
    out.set(row.personId, map);
  }
  return out;
}

/** One ledger total per person, type and entry date, oldest first: lets a caller read a balance as it stood on any date. */
export interface LedgerDayTotal {
  readonly personId: string;
  readonly typeId: string;
  readonly entryDate: string;
  readonly minutes: number;
}

export async function ledgerDayTotals(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<LedgerDayTotal[]> {
  if (personIds.length === 0) return [];
  const rows = await executor
    .select({
      personId: timeOffLedger.personId,
      typeId: timeOffLedger.typeId,
      entryDate: timeOffLedger.entryDate,
      minutes: sql<number>`sum(${timeOffLedger.minutes})::int`,
    })
    .from(timeOffLedger)
    .where(and(eq(timeOffLedger.orgId, orgId), inArray(timeOffLedger.personId, [...personIds])))
    .groupBy(timeOffLedger.personId, timeOffLedger.typeId, timeOffLedger.entryDate)
    .orderBy(asc(timeOffLedger.entryDate));
  return rows.map((row) => ({
    personId: row.personId,
    typeId: row.typeId,
    entryDate: String(row.entryDate),
    minutes: Number(row.minutes),
  }));
}

export async function balanceOne(
  executor: Executor,
  orgId: string,
  personId: string,
  typeId: string,
): Promise<number> {
  const [row] = await executor
    .select({ minutes: sql<number>`coalesce(sum(${timeOffLedger.minutes}), 0)::int` })
    .from(timeOffLedger)
    .where(
      and(
        eq(timeOffLedger.orgId, orgId),
        eq(timeOffLedger.personId, personId),
        eq(timeOffLedger.typeId, typeId),
      ),
    );
  return Number(row?.minutes ?? 0);
}

/** The approved weeks (home site) among the weeks a range touches: time off there would change hours already approved. */
export async function approvedWeeksIn(
  executor: Executor,
  orgId: string,
  person: PersonBasis,
  startDate: string,
  endDate: string,
): Promise<string[]> {
  const weeks = [
    ...new Set(rangeDates(startDate, endDate).map((date) => weekStartOf(date, person.siteWeekStart))),
  ];
  if (weeks.length === 0) return [];
  const rows = await executor
    .select({ weekStart: weekApprovals.weekStart })
    .from(weekApprovals)
    .where(
      and(
        eq(weekApprovals.orgId, orgId),
        eq(weekApprovals.siteId, person.homeSiteId),
        eq(weekApprovals.status, 'approved'),
        inArray(weekApprovals.weekStart, weeks),
      ),
    );
  return rows.map((row) => row.weekStart).sort();
}

/**
 * Holds back an approval of every week a range touches, for a save that changes their hours. The person's punch lock
 * comes first, as in a punch: it also keeps a rule save from rebuilding the same card at the same time (F-187).
 */
export async function lockTimeOffWeeks(
  tx: Executor,
  orgId: string,
  person: PersonBasis,
  startDate: string,
  endDate: string,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crew-punch:${person.id}`}))`);
  await lockWeekHours(
    tx,
    orgId,
    rangeDates(startDate, endDate).map((date) => weekStartOf(date, person.siteWeekStart)),
  );
}

/** After approve or cancel: time cards of every week the range touches, then attendance of its past days. */
export async function afterTimeOffChange(
  tx: Executor,
  orgId: string,
  person: PersonBasis,
  startDate: string,
  endDate: string,
): Promise<void> {
  const dates = rangeDates(startDate, endDate);
  const weeks = new Map<string, string>();
  for (const date of dates) weeks.set(weekStartOf(date, person.siteWeekStart), date);
  for (const date of weeks.values()) await rebuildTimeCards(tx, orgId, person.id, date);
  await recomputePersonDays(tx, orgId, person.id, dates);
}

export { approvedTimeOffBetween, timeOffMinutesByDate } from './time-off-days';
