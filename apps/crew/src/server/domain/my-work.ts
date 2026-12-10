/**
 * My work (docs/crew/SPEC.md 6.1 `/me`), Phase 2 part: my next shifts, open shifts I can pick up,
 * coworkers' shifts I can swap with, my requests and my notices. Self rights only (any role,
 * including none, for a user linked to a live person). Everything here is what was last sent
 * (`published.ts`): an edit to a published week shows after Send changes.
 */
import 'server-only';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  people,
  publishedAssignments,
  publishedShifts,
  shiftTemplates,
  sites,
} from '@/server/db/schema';
import { notFound } from '@/server/errors';
import { addDays } from '@/lib/dates';
import { openSlots, paidMinutes, type ScheduleWarning } from '@/lib/schedule';
import { formatClock } from '@/lib/time/zone';
import { requireSelf } from './access';
import { isUuid, todayInZone, type DomainContext } from './_shared';
import { listMyNotices, type NoticeDto } from './notices';
import { personName } from './schedule-dto';
import { warningsFor } from './schedule-core';
import { expireRequests, requestsOfPerson, swapsAskedOf, type RequestDto } from './shift-requests';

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
  readonly person: {
    readonly id: string;
    readonly name: string;
    readonly number: string;
    readonly siteName: string;
  };
  readonly today: string;
  readonly shifts: readonly MyShiftDto[];
  readonly open: readonly OpenShiftDto[];
  readonly requests: readonly RequestDto[];
  /** Swaps a coworker asked me for, still open: mine to answer, or agreed and with the supervisor. */
  readonly asks: readonly RequestDto[];
  readonly notices: readonly NoticeDto[];
  readonly unread: number;
}

/** Shifts as they were sent, joined with their names. */
function upcoming() {
  return db
    .select({
      shift: publishedShifts,
      siteName: sites.name,
      timezone: sites.timezone,
      areaName: areas.name,
      templateName: shiftTemplates.name,
    })
    .from(publishedShifts)
    .innerJoin(sites, and(eq(sites.orgId, publishedShifts.orgId), eq(sites.id, publishedShifts.siteId)))
    .leftJoin(areas, and(eq(areas.orgId, publishedShifts.orgId), eq(areas.id, publishedShifts.areaId)))
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, publishedShifts.orgId), eq(shiftTemplates.id, publishedShifts.templateId)),
    );
}

type UpcomingRow = Awaited<ReturnType<ReturnType<typeof upcoming>['where']>>[number];

const toShift = (row: UpcomingRow, pending: boolean): MyShiftDto => ({
  id: row.shift.shiftId,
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
  const [found] = await db
    .select({ person: people, siteName: sites.name, timezone: sites.timezone })
    .from(people)
    .innerJoin(sites, and(eq(sites.orgId, people.orgId), eq(sites.id, people.homeSiteId)))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, access.linkedPersonId)));
  if (!found) throw notFound('Your person');
  const { person } = found;
  const today = todayInZone(found.timezone);
  const now = new Date();
  const until = addDays(today, 29);
  const mineIds = db
    .select({ id: publishedAssignments.shiftId })
    .from(publishedAssignments)
    .where(and(eq(publishedAssignments.orgId, ctx.orgId), eq(publishedAssignments.personId, person.id)));
  const [mineRows, openRows, requests, asks, notices] = await Promise.all([
    upcoming()
      .where(
        and(
          eq(publishedShifts.orgId, ctx.orgId),
          eq(publishedShifts.status, 'active'),
          gt(publishedShifts.endAt, now),
          lt(publishedShifts.workDate, until),
          inArray(publishedShifts.shiftId, mineIds),
        ),
      )
      .orderBy(asc(publishedShifts.startAt)),
    upcoming()
      .where(
        and(
          eq(publishedShifts.orgId, ctx.orgId),
          eq(publishedShifts.status, 'active'),
          gt(publishedShifts.startAt, now),
          lt(publishedShifts.workDate, addDays(today, 22)),
          eq(publishedShifts.siteId, person.homeSiteId),
          notInArray(publishedShifts.shiftId, mineIds),
        ),
      )
      .orderBy(asc(publishedShifts.startAt))
      .limit(200),
    requestsOfPerson(db, ctx.orgId, person.id),
    swapsAskedOf(db, ctx.orgId, person.id),
    listMyNotices(ctx, { limit: 10 }),
  ]);
  const counts = openRows.length
    ? await db
        .select({ shiftId: publishedAssignments.shiftId, n: sql<number>`count(*)::int` })
        .from(publishedAssignments)
        .where(
          and(
            eq(publishedAssignments.orgId, ctx.orgId),
            inArray(
              publishedAssignments.shiftId,
              openRows.map((row) => row.shift.shiftId),
            ),
          ),
        )
        .groupBy(publishedAssignments.shiftId)
    : [];
  const takenBy = new Map(counts.map((row) => [row.shiftId, row.n]));
  const waiting = new Set(
    requests.filter((request) => request.status === 'pending').map((request) => request.shift.id),
  );
  const open: OpenShiftDto[] = [];
  for (const row of openRows) {
    const slots = openSlots(row.shift.headcount, takenBy.get(row.shift.shiftId) ?? 0);
    if (slots === 0) continue;
    const warnings = await warningsFor(
      db,
      ctx.orgId,
      { id: person.id, status: person.status, startDate: person.startDate, endDate: person.endDate },
      {
        shiftId: row.shift.shiftId,
        siteId: row.shift.siteId,
        weekStart: row.shift.weekStart,
        workDate: row.shift.workDate,
        startAt: row.shift.startAt,
        endAt: row.shift.endAt,
        unpaidBreakMinutes: row.shift.unpaidBreakMinutes,
      },
      { asSent: true },
    );
    open.push({ ...toShift(row, waiting.has(row.shift.shiftId)), openSlots: slots, warnings });
    if (open.length >= 30) break;
  }
  return {
    person: { id: person.id, name: personName(person), number: person.number, siteName: found.siteName },
    today,
    shifts: mineRows.map((row) => toShift(row, waiting.has(row.shift.shiftId))),
    open,
    requests,
    asks,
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
export const swapOptions = scoped(async function swapOptions(
  ctx: DomainContext,
  shiftId: string,
): Promise<SwapOptionDto[]> {
  const access = await requireSelf(ctx);
  if (!isUuid(shiftId)) throw notFound('That shift');
  const [mine] = await upcoming().where(
    and(eq(publishedShifts.orgId, ctx.orgId), eq(publishedShifts.shiftId, shiftId)),
  );
  const [onIt] = await db
    .select({ id: publishedAssignments.id })
    .from(publishedAssignments)
    .where(
      and(
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedAssignments.shiftId, shiftId),
        eq(publishedAssignments.personId, access.linkedPersonId),
      ),
    );
  if (!mine || !onIt) throw notFound('That shift');
  const mineIds = db
    .select({ id: publishedAssignments.shiftId })
    .from(publishedAssignments)
    .where(
      and(
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedAssignments.personId, access.linkedPersonId),
      ),
    );
  const onMine = db
    .select({ id: publishedAssignments.personId })
    .from(publishedAssignments)
    .where(
      and(eq(publishedAssignments.orgId, ctx.orgId), eq(publishedAssignments.shiftId, mine.shift.shiftId)),
    );
  const found = await db
    .select({
      shift: publishedShifts,
      timezone: sites.timezone,
      templateName: shiftTemplates.name,
      person: people,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .innerJoin(sites, and(eq(sites.orgId, publishedShifts.orgId), eq(sites.id, publishedShifts.siteId)))
    .innerJoin(
      people,
      and(eq(people.orgId, publishedAssignments.orgId), eq(people.id, publishedAssignments.personId)),
    )
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, publishedShifts.orgId), eq(shiftTemplates.id, publishedShifts.templateId)),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, ctx.orgId),
        eq(publishedShifts.status, 'active'),
        eq(publishedShifts.siteId, mine.shift.siteId),
        ne(publishedAssignments.personId, access.linkedPersonId),
        ne(publishedShifts.shiftId, mine.shift.shiftId),
        gt(publishedShifts.startAt, new Date()),
        sql`${publishedShifts.workDate} between ${addDays(mine.shift.workDate, -14)} and ${addDays(mine.shift.workDate, 14)}`,
        notInArray(publishedShifts.shiftId, mineIds),
        notInArray(publishedAssignments.personId, onMine),
        isNull(people.deletedAt),
        ne(people.status, 'ended'),
        // Only someone with a login can say yes.
        isNotNull(people.userId),
      ),
    )
    .orderBy(asc(publishedShifts.startAt))
    .limit(500);
  return found.map((row) => ({
    shiftId: row.shift.shiftId,
    personId: row.person.id,
    personName: personName(row.person),
    workDate: row.shift.workDate,
    time: `${formatClock(row.shift.startAt, row.timezone)} to ${formatClock(row.shift.endAt, row.timezone)}`,
    templateName: row.templateName,
  }));
});
