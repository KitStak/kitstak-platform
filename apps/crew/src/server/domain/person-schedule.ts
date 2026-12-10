/**
 * The person Schedule tab (docs/crew/SPEC.md 6.1 `/people/[id]`): the next 4 weeks of this person's
 * shifts, week by week, with whether each week is a draft or sent, and the days they are out on
 * approved time off (marked on that day's shift, which then does not count toward the week's paid hours). Anyone with `schedule:read` (viewer and up) inside their site scope. The time
 * off type stays private: the schedule only says "Out", the same as the week grid.
 */
import 'server-only';
import { and, asc, eq, gte, inArray, isNull, lt, lte } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  people,
  scheduleWeeks,
  shiftAssignments,
  shiftTemplates,
  shifts,
  sites,
  timeOffRequests,
} from '@/server/db/schema';
import { notFound } from '@/server/errors';
import { addDays } from '@/lib/dates';
import { paidMinutes } from '@/lib/schedule';
import { formatClock, weekStartOf } from '@/lib/time/zone';
import { requireCrew } from './access';
import { isUuid, todayInZone, type DomainContext } from './_shared';
import { peopleScope } from './people';

/** How far ahead the tab looks (SPEC 6.1: the next 4 weeks). */
export const PERSON_SCHEDULE_WEEKS = 4;

export interface PersonShiftDto {
  readonly id: string;
  readonly workDate: string;
  readonly time: string;
  readonly paidMinutes: number;
  readonly siteName: string;
  readonly areaName: string | null;
  readonly templateName: string | null;
  /** The person is out on approved time off that day, but still on this shift (a supervisor takes them off it). */
  readonly out: boolean;
}

export interface PersonScheduleWeekDto {
  readonly weekStart: string;
  /** `published` = sent to the crew, `draft` = still being built, `none` = no schedule yet. */
  readonly status: 'published' | 'draft' | 'none';
  readonly changedSincePublish: boolean;
  readonly shifts: readonly PersonShiftDto[];
  /** Paid minutes of the shifts this person will work: a shift on a day they are out does not count. */
  readonly paidMinutes: number;
  /** Shifts this week on a day the person is out (still on the schedule). */
  readonly outShifts: number;
  /** Days in this week the person is out on approved time off, with or without a shift. */
  readonly outDays: readonly string[];
}

export interface PersonScheduleDto {
  readonly personId: string;
  readonly siteId: string;
  readonly today: string;
  readonly weeks: readonly PersonScheduleWeekDto[];
}

/** Every date from `from` to `to`, both included. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) out.push(day);
  return out;
}

export const readPersonSchedule = scoped(async function readPersonSchedule(
  ctx: DomainContext,
  personId: string,
  now: Date = new Date(),
): Promise<PersonScheduleDto> {
  const access = await requireCrew(ctx, 'schedule:read');
  if (!isUuid(personId)) throw notFound('That person');
  const [person] = await db
    .select({
      id: people.id,
      homeSiteId: people.homeSiteId,
      timezone: sites.timezone,
      weekStart: sites.weekStart,
    })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(
      and(
        eq(people.orgId, ctx.orgId),
        eq(people.id, personId),
        isNull(people.deletedAt),
        peopleScope(access),
      ),
    );
  if (!person) throw notFound('That person');
  const today = todayInZone(person.timezone, now);
  const first = weekStartOf(today, person.weekStart);
  const end = addDays(first, PERSON_SCHEDULE_WEEKS * 7);

  const shiftRows = await db
    .select({
      shift: shifts,
      siteName: sites.name,
      timezone: sites.timezone,
      areaName: areas.name,
      templateName: shiftTemplates.name,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, and(eq(shifts.orgId, shiftAssignments.orgId), eq(shifts.id, shiftAssignments.shiftId)))
    .innerJoin(sites, and(eq(sites.orgId, shifts.orgId), eq(sites.id, shifts.siteId)))
    .leftJoin(areas, and(eq(areas.orgId, shifts.orgId), eq(areas.id, shifts.areaId)))
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, shifts.orgId), eq(shiftTemplates.id, shifts.templateId)),
    )
    .where(
      and(
        eq(shiftAssignments.orgId, ctx.orgId),
        eq(shiftAssignments.personId, person.id),
        isNull(shiftAssignments.deletedAt),
        isNull(shifts.deletedAt),
        eq(shifts.status, 'active'),
        gte(shifts.workDate, first),
        lt(shifts.workDate, end),
      ),
    )
    .orderBy(asc(shifts.startAt));

  const siteIds = [...new Set([person.homeSiteId, ...shiftRows.map((row) => row.shift.siteId)])];
  const weekRows = await db
    .select({
      siteId: scheduleWeeks.siteId,
      weekStart: scheduleWeeks.weekStart,
      status: scheduleWeeks.status,
      changed: scheduleWeeks.changedSincePublish,
    })
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, ctx.orgId),
        inArray(scheduleWeeks.siteId, siteIds),
        gte(scheduleWeeks.weekStart, first),
        lt(scheduleWeeks.weekStart, end),
      ),
    );

  const offRows = await db
    .select({ startDate: timeOffRequests.startDate, endDate: timeOffRequests.endDate })
    .from(timeOffRequests)
    .where(
      and(
        eq(timeOffRequests.orgId, ctx.orgId),
        eq(timeOffRequests.personId, person.id),
        eq(timeOffRequests.status, 'approved'),
        lte(timeOffRequests.startDate, addDays(end, -1)),
        gte(timeOffRequests.endDate, first),
      ),
    );
  const outDays = new Set(
    offRows.flatMap((row) =>
      datesBetween(
        row.startDate < first ? first : row.startDate,
        row.endDate >= end ? addDays(end, -1) : row.endDate,
      ),
    ),
  );

  const weeks: PersonScheduleWeekDto[] = [];
  for (let index = 0; index < PERSON_SCHEDULE_WEEKS; index += 1) {
    const weekStart = addDays(first, index * 7);
    const weekEnd = addDays(weekStart, 7);
    const mine = shiftRows
      .filter((row) => row.shift.workDate >= weekStart && row.shift.workDate < weekEnd)
      .map((row) => ({
        id: row.shift.id,
        workDate: row.shift.workDate,
        time: `${formatClock(row.shift.startAt, row.timezone)} to ${formatClock(row.shift.endAt, row.timezone)}`,
        paidMinutes: paidMinutes(row.shift.startAt, row.shift.endAt, row.shift.unpaidBreakMinutes),
        siteName: row.siteName,
        areaName: row.areaName,
        templateName: row.templateName,
        out: outDays.has(row.shift.workDate),
      }));
    const home = weekRows.find((row) => row.siteId === person.homeSiteId && row.weekStart === weekStart);
    const anyPublished = weekRows.some((row) => row.weekStart === weekStart && row.status === 'published');
    const status: PersonScheduleWeekDto['status'] =
      home?.status === 'published' || anyPublished
        ? 'published'
        : home
          ? 'draft'
          : mine.length > 0
            ? 'draft'
            : 'none';
    weeks.push({
      weekStart,
      status,
      changedSincePublish: weekRows.some((row) => row.weekStart === weekStart && row.changed),
      shifts: mine,
      paidMinutes: mine.reduce((sum, shift) => sum + (shift.out ? 0 : shift.paidMinutes), 0),
      outShifts: mine.filter((shift) => shift.out).length,
      outDays: [...outDays].filter((day) => day >= weekStart && day < weekEnd).sort(),
    });
  }
  return { personId: person.id, siteId: person.homeSiteId, today, weeks };
});
