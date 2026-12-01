/**
 * My work (docs/crew/SPEC.md 6.1 `/me`), Phase 2 part: my next shifts, open shifts I can pick up,
 * coworkers' shifts I can swap with, my requests and my notices. Self rights only (any role,
 * including none, for a user linked to a live person). Only published weeks show.
 */
import 'server-only';
import { and, asc, eq, gt, inArray, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { areas, people, scheduleWeeks, shiftAssignments, shiftTemplates, shifts, sites } from '@/server/db/schema';
import { notFound } from '@/server/errors';
import { addDays } from '@/lib/dates';
import { openSlots, paidMinutes, type ScheduleWarning } from '@/lib/schedule';
import { formatClock } from '@/lib/time/zone';
import { requireSelf } from './access';
import { isUuid, todayInZone, type DomainContext } from './_shared';
import { listMyNotices, type NoticeDto } from './notices';
import { personName } from './schedule-dto';
import { warningsFor } from './schedule-core';
import { expireRequests, requestsOfPerson, type RequestDto } from './shift-requests';

export interface MyShiftDto {
  readonly id: string;
  readonly siteName: string;
  readonly workDate: string;
  readonly time: string;
  readonly paidMinutes: number;
  readonly areaName: string | null;
  readonly templateName: string | null;
  /** A drop or swap is already waiting for this shift. */
  readonly pending: boolean;
}

export interface OpenShiftDto extends MyShiftDto {
  readonly openSlots: number;
  readonly warnings: readonly ScheduleWarning[];
}

export interface MyWorkDto {
  readonly person: { readonly id: string; readonly name: string; readonly number: string; readonly siteName: string };
  readonly today: string;
  readonly shifts: readonly MyShiftDto[];
  readonly open: readonly OpenShiftDto[];
  readonly requests: readonly RequestDto[];
  readonly notices: readonly NoticeDto[];
  readonly unread: number;
}

/** Published, active, not started shifts at or after now, joined with their names. */
function upcoming() {
  return db
    .select({ shift: shifts, siteName: sites.name, timezone: sites.timezone, areaName: areas.name, templateName: shiftTemplates.name })
    .from(shifts)
    .innerJoin(sites, and(eq(sites.orgId, shifts.orgId), eq(sites.id, shifts.siteId)))
    .innerJoin(scheduleWeeks, and(eq(scheduleWeeks.orgId, shifts.orgId), eq(scheduleWeeks.siteId, shifts.siteId), eq(scheduleWeeks.weekStart, shifts.weekStart), eq(scheduleWeeks.status, 'published')))
    .leftJoin(areas, and(eq(areas.orgId, shifts.orgId), eq(areas.id, shifts.areaId)))
    .leftJoin(shiftTemplates, and(eq(shiftTemplates.orgId, shifts.orgId), eq(shiftTemplates.id, shifts.templateId)));
}

type UpcomingRow = Awaited<ReturnType<ReturnType<typeof upcoming>['where']>>[number];

const toShift = (row: UpcomingRow, pending: boolean): MyShiftDto => ({
  id: row.shift.id,
  siteName: row.siteName,
  workDate: row.shift.workDate,
  time: `${formatClock(row.shift.startAt, row.timezone)} to ${formatClock(row.shift.endAt, row.timezone)}`,
  paidMinutes: paidMinutes(row.shift.startAt, row.shift.endAt, row.shift.unpaidBreakMinutes),
  areaName: row.areaName,
  templateName: row.templateName,
  pending,
});

export const getMyWork = scoped(async function getMyWork(ctx: DomainContext): Promise<MyWorkDto> {
  const access = await requireSelf(ctx);
  await expireRequests(db, ctx.orgId);
  const [found] = await db.select({ person: people, siteName: sites.name, timezone: sites.timezone }).from(people).innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId))).where(and(eq(people.orgId, ctx.orgId), eq(people.id, access.linkedPersonId)));
  if (!found) throw notFound('Your person');
  const { person } = found;
  const today = todayInZone(found.timezone);
  const now = new Date();
  const until = addDays(today, 29);
  const mineIds = db.select({ id: shiftAssignments.shiftId }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.personId, person.id), isNull(shiftAssignments.deletedAt)));
  const [mineRows, openRows, requests, notices] = await Promise.all([
    upcoming()
      .where(and(eq(shifts.orgId, ctx.orgId), isNull(shifts.deletedAt), eq(shifts.status, 'active'), gt(shifts.endAt, now), lt(shifts.workDate, until), inArray(shifts.id, mineIds)))
      .orderBy(asc(shifts.startAt)),
    upcoming()
      .where(and(eq(shifts.orgId, ctx.orgId), isNull(shifts.deletedAt), eq(shifts.status, 'active'), gt(shifts.startAt, now), lt(shifts.workDate, addDays(today, 22)), eq(shifts.siteId, person.homeSiteId), notInArray(shifts.id, mineIds)))
      .orderBy(asc(shifts.startAt))
      .limit(200),
    requestsOfPerson(db, ctx.orgId, person.id),
    listMyNotices(ctx, { limit: 10 }),
  ]);
  const counts = openRows.length
    ? await db.select({ shiftId: shiftAssignments.shiftId, n: sql<number>`count(*)::int` }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), inArray(shiftAssignments.shiftId, openRows.map((row) => row.shift.id)), isNull(shiftAssignments.deletedAt))).groupBy(shiftAssignments.shiftId)
    : [];
  const takenBy = new Map(counts.map((row) => [row.shiftId, row.n]));
  const waiting = new Set(requests.filter((request) => request.status === 'pending').map((request) => request.shift.id));
  const open: OpenShiftDto[] = [];
  for (const row of openRows) {
    const slots = openSlots(row.shift.headcount, takenBy.get(row.shift.id) ?? 0);
    if (slots === 0) continue;
    const warnings = await warningsFor(db, ctx.orgId, { id: person.id, status: person.status, startDate: person.startDate, endDate: person.endDate }, { shiftId: row.shift.id, siteId: row.shift.siteId, weekStart: row.shift.weekStart, workDate: row.shift.workDate, startAt: row.shift.startAt, endAt: row.shift.endAt, unpaidBreakMinutes: row.shift.unpaidBreakMinutes });
    open.push({ ...toShift(row, waiting.has(row.shift.id)), openSlots: slots, warnings });
    if (open.length >= 30) break;
  }
  return {
    person: { id: person.id, name: personName(person), number: person.number, siteName: found.siteName },
    today,
    shifts: mineRows.map((row) => toShift(row, waiting.has(row.shift.id))),
    open,
    requests,
    notices: notices.items,
    unread: notices.unread,
  };
});

export interface SwapOptionDto {
  readonly shiftId: string;
  readonly personId: string;
  readonly personName: string;
  readonly workDate: string;
  readonly time: string;
  readonly templateName: string | null;
}

/** Coworkers' published shifts at the same site, within two weeks of mine, that I could trade for. */
export const swapOptions = scoped(async function swapOptions(ctx: DomainContext, shiftId: string): Promise<SwapOptionDto[]> {
  const access = await requireSelf(ctx);
  if (!isUuid(shiftId)) throw notFound('That shift');
  const [mine] = await upcoming().where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, shiftId), isNull(shifts.deletedAt)));
  const [onIt] = await db.select({ id: shiftAssignments.id }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.shiftId, shiftId), eq(shiftAssignments.personId, access.linkedPersonId), isNull(shiftAssignments.deletedAt)));
  if (!mine || !onIt) throw notFound('That shift');
  const mineIds = db.select({ id: shiftAssignments.shiftId }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.personId, access.linkedPersonId), isNull(shiftAssignments.deletedAt)));
  const onMine = db.select({ id: shiftAssignments.personId }).from(shiftAssignments).where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.shiftId, mine.shift.id), isNull(shiftAssignments.deletedAt)));
  const found = await db
    .select({ shift: shifts, timezone: sites.timezone, templateName: shiftTemplates.name, person: people })
    .from(shiftAssignments)
    .innerJoin(shifts, and(eq(shifts.orgId, shiftAssignments.orgId), eq(shifts.id, shiftAssignments.shiftId)))
    .innerJoin(sites, and(eq(sites.orgId, shifts.orgId), eq(sites.id, shifts.siteId)))
    .innerJoin(scheduleWeeks, and(eq(scheduleWeeks.orgId, shifts.orgId), eq(scheduleWeeks.siteId, shifts.siteId), eq(scheduleWeeks.weekStart, shifts.weekStart), eq(scheduleWeeks.status, 'published')))
    .innerJoin(people, and(eq(people.orgId, shiftAssignments.orgId), eq(people.id, shiftAssignments.personId)))
    .leftJoin(shiftTemplates, and(eq(shiftTemplates.orgId, shifts.orgId), eq(shiftTemplates.id, shifts.templateId)))
    .where(
      and(
        eq(shiftAssignments.orgId, ctx.orgId),
        isNull(shiftAssignments.deletedAt),
        isNull(shifts.deletedAt),
        eq(shifts.status, 'active'),
        eq(shifts.siteId, mine.shift.siteId),
        ne(shiftAssignments.personId, access.linkedPersonId),
        ne(shifts.id, mine.shift.id),
        gt(shifts.startAt, new Date()),
        sql`${shifts.workDate} between ${addDays(mine.shift.workDate, -14)} and ${addDays(mine.shift.workDate, 14)}`,
        notInArray(shifts.id, mineIds),
        notInArray(shiftAssignments.personId, onMine),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
      ),
    )
    .orderBy(asc(shifts.startAt))
    .limit(500);
  return found.map((row) => ({ shiftId: row.shift.id, personId: row.person.id, personName: personName(row.person), workDate: row.shift.workDate, time: `${formatClock(row.shift.startAt, row.timezone)} to ${formatClock(row.shift.endAt, row.timezone)}`, templateName: row.templateName }));
});
