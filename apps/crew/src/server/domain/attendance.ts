/**
 * Attendance (docs/crew/SPEC.md 4.7 and 6.1 `/attendance`): late, early out, no call no show and
 * called out, by site and date range, with a per person count for the range. A supervisor can excuse
 * an event with a reason (kept, marked excused), take the excuse back, or void a wrong one with a reason
 * (kept on record, never made again). Called out is typed by a supervisor (from Today or here) or by
 * the person in `/me` before the shift starts ("I will miss my shift"), which tells the supervisors.
 * Every change is logged.
 *
 * Sight (3.2): owner, admin and payroll every site; supervisors their sites. Leads and viewers never
 * see attendance (no read here returns it to them).
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { crewAtSite, seesSite } from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { attendanceEvents, people, publishedAssignments, publishedShifts, sites } from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { toCsv, exportFileName } from '@/lib/csv';
import {
  ATTENDANCE_KINDS,
  ATTENDANCE_LABELS,
  describeEvent,
  type AttendanceKind,
} from '@/lib/time/attendance';
import { formatClock } from '@/lib/time/zone';
import { logActivity } from './activity';
import { requireCrew, requireSelf, type CrewAccess } from './access';
import { recomputeAttendanceDay } from './attendance-engine';
import { decidersFor } from './deciders';
import { addNotices, noticeSubject } from './notices';
import { personName } from './schedule-dto';
import { nameOr, userNames } from './week-hours';
import { assertVersion, cleanText, inTx, isUuid, todayInZone, type DomainContext } from './_shared';

export type AttendanceState = 'open' | 'excused' | 'voided' | 'all';

export interface AttendanceEventDto {
  readonly id: string;
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly kind: AttendanceKind;
  readonly label: string;
  readonly description: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly workDate: string;
  readonly shiftText: string | null;
  readonly minutes: number | null;
  readonly source: 'auto' | 'manual';
  readonly excused: boolean;
  readonly excuseReason: string | null;
  readonly excusedBy: string | null;
  readonly voided: boolean;
  readonly voidReason: string | null;
  readonly voidedBy: string | null;
  readonly note: string | null;
  readonly enteredBy: string | null;
  readonly version: number;
}

export interface PersonCount {
  readonly personId: string;
  readonly name: string;
  readonly number: string;
  readonly late: number;
  readonly earlyOut: number;
  readonly noShow: number;
  readonly calledOut: number;
  readonly total: number;
}

export interface AttendanceFilters {
  readonly siteId?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly kind?: string | null;
  readonly state?: string | null;
  readonly personId?: string | null;
}

export interface AttendanceDto {
  readonly sites: readonly {
    readonly id: string;
    readonly name: string;
    readonly lastRollover: string | null;
  }[];
  readonly siteId: string | null;
  readonly from: string;
  readonly to: string;
  readonly kind: AttendanceKind | null;
  readonly state: AttendanceState;
  readonly personId: string | null;
  readonly events: readonly AttendanceEventDto[];
  readonly counts: readonly PersonCount[];
  readonly totals: Readonly<Record<AttendanceKind, number>>;
  readonly truncated: boolean;
  readonly canEdit: boolean;
  /** People in scope, for "Mark called out". */
  readonly people: readonly { readonly id: string; readonly name: string; readonly number: string }[];
  readonly today: string;
}

const MAX_ROWS = 500;
const isKind = (value: unknown): value is AttendanceKind =>
  typeof value === 'string' && (ATTENDANCE_KINDS as readonly string[]).includes(value);

async function sitesInScope(ctx: DomainContext, access: CrewAccess) {
  const rows = await db
    .select({
      id: sites.id,
      name: sites.name,
      timezone: sites.timezone,
      lastRollover: sites.lastRolloverDate,
      isDefault: sites.isDefault,
    })
    .from(sites)
    .where(and(eq(sites.orgId, ctx.orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(asc(sites.name));
  return rows
    .filter((site) => seesSite(access, site.id))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

type EventRow = typeof attendanceEvents.$inferSelect & {
  readonly firstName: string;
  readonly lastName: string;
  readonly preferredName: string | null;
  readonly number: string;
  readonly siteName: string;
  readonly timezone: string;
};

function toDto(row: EventRow, names: ReadonlyMap<string, string>): AttendanceEventDto {
  const kind = row.kind as AttendanceKind;
  return {
    id: row.id,
    personId: row.personId,
    name: personName(row),
    number: row.number,
    kind,
    label: ATTENDANCE_LABELS[kind],
    description: describeEvent(kind, row.minutes),
    siteId: row.siteId,
    siteName: row.siteName,
    workDate: row.workDate,
    shiftText:
      row.shiftStart && row.shiftEnd
        ? `${formatClock(row.shiftStart, row.timezone)} to ${formatClock(row.shiftEnd, row.timezone)}`
        : null,
    minutes: row.minutes,
    source: row.source as 'auto' | 'manual',
    excused: row.excused,
    excuseReason: row.excuseReason,
    excusedBy: row.excusedBy ? nameOr(names, row.excusedBy) : null,
    voided: row.voidedAt !== null,
    voidReason: row.voidReason,
    voidedBy: row.voidedBy ? nameOr(names, row.voidedBy) : null,
    note: row.note,
    enteredBy: row.createdBy ? nameOr(names, row.createdBy) : null,
    version: row.version,
  };
}

async function loadEvents(
  ctx: DomainContext,
  where: {
    siteIds: readonly string[];
    from: string;
    to: string;
    personId?: string | null;
    kind?: AttendanceKind | null;
  },
) {
  if (where.siteIds.length === 0) return [];
  const rows = await db
    .select({
      event: attendanceEvents,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      number: people.number,
      siteName: sites.name,
      timezone: sites.timezone,
    })
    .from(attendanceEvents)
    .innerJoin(
      people,
      and(eq(people.orgId, attendanceEvents.orgId), eq(people.id, attendanceEvents.personId)),
    )
    .innerJoin(sites, and(eq(sites.orgId, attendanceEvents.orgId), eq(sites.id, attendanceEvents.siteId)))
    .where(
      and(
        eq(attendanceEvents.orgId, ctx.orgId),
        isNull(attendanceEvents.deletedAt),
        inArray(attendanceEvents.siteId, [...where.siteIds]),
        gte(attendanceEvents.workDate, where.from),
        lte(attendanceEvents.workDate, where.to),
        where.personId ? eq(attendanceEvents.personId, where.personId) : undefined,
        where.kind ? eq(attendanceEvents.kind, where.kind) : undefined,
      ),
    )
    .orderBy(desc(attendanceEvents.workDate), asc(people.lastName), asc(people.firstName))
    .limit(MAX_ROWS * 4);
  return rows.map((row): EventRow => ({
    ...row.event,
    firstName: row.firstName,
    lastName: row.lastName,
    preferredName: row.preferredName,
    number: row.number,
    siteName: row.siteName,
    timezone: row.timezone,
  }));
}

function countsOf(rows: readonly EventRow[]): PersonCount[] {
  const by = new Map<string, PersonCount>();
  for (const row of rows) {
    if (row.voidedAt !== null || row.excused) continue;
    const current = by.get(row.personId) ?? {
      personId: row.personId,
      name: personName(row),
      number: row.number,
      late: 0,
      earlyOut: 0,
      noShow: 0,
      calledOut: 0,
      total: 0,
    };
    by.set(row.personId, {
      ...current,
      late: current.late + (row.kind === 'late' ? 1 : 0),
      earlyOut: current.earlyOut + (row.kind === 'early_out' ? 1 : 0),
      noShow: current.noShow + (row.kind === 'no_call_no_show' ? 1 : 0),
      calledOut: current.calledOut + (row.kind === 'called_out' ? 1 : 0),
      total: current.total + 1,
    });
  }
  return [...by.values()].sort(
    (a, b) => b.noShow - a.noShow || b.total - a.total || a.name.localeCompare(b.name),
  );
}

function readRange(filters: AttendanceFilters, today: string): { from: string; to: string } {
  const to = isRealDate(filters.to) ? filters.to : today;
  const from = isRealDate(filters.from) && filters.from <= to ? filters.from : addDays(to, -13);
  return { from: from < addDays(to, -366) ? addDays(to, -366) : from, to };
}

export const readAttendance = scoped(async function readAttendance(
  ctx: DomainContext,
  filters: AttendanceFilters = {},
): Promise<AttendanceDto> {
  const access = await requireCrew(ctx, 'attendance:read');
  const siteList = await sitesInScope(ctx, access);
  const siteId =
    filters.siteId && siteList.some((site) => site.id === filters.siteId) ? filters.siteId : null;
  const zone = siteList.find((site) => site.id === siteId)?.timezone ?? siteList[0]?.timezone ?? 'UTC';
  const { from, to } = readRange(filters, todayInZone(zone));
  const kind = isKind(filters.kind) ? filters.kind : null;
  const state: AttendanceState =
    filters.state === 'excused' || filters.state === 'voided' || filters.state === 'all'
      ? filters.state
      : 'open';
  const personId = filters.personId && isUuid(filters.personId) ? filters.personId : null;
  const rows = await loadEvents(ctx, {
    siteIds: siteId ? [siteId] : siteList.map((site) => site.id),
    from,
    to,
    personId,
    kind,
  });
  const shown = rows.filter((row) =>
    state === 'voided'
      ? row.voidedAt !== null
      : row.voidedAt === null && (state === 'all' || (state === 'excused' ? row.excused : !row.excused)),
  );
  const names = await userNames(
    db,
    shown.flatMap((row) => [row.excusedBy, row.voidedBy, row.createdBy]),
  );
  const scopeIds = siteId ? [siteId] : siteList.map((site) => site.id);
  const peopleRows =
    scopeIds.length > 0
      ? await db
          .select({
            id: people.id,
            firstName: people.firstName,
            lastName: people.lastName,
            preferredName: people.preferredName,
            number: people.number,
          })
          .from(people)
          .where(
            and(
              eq(people.orgId, ctx.orgId),
              isNull(people.deletedAt),
              ne(people.status, 'ended'),
              inArray(people.homeSiteId, scopeIds),
            ),
          )
          .orderBy(asc(people.lastName), asc(people.firstName))
      : [];
  const totals: Record<AttendanceKind, number> = { late: 0, early_out: 0, no_call_no_show: 0, called_out: 0 };
  for (const row of rows) if (row.voidedAt === null && !row.excused) totals[row.kind as AttendanceKind] += 1;
  return {
    sites: siteList.map((site) => ({ id: site.id, name: site.name, lastRollover: site.lastRollover })),
    siteId,
    from,
    to,
    kind,
    state,
    personId,
    events: shown.slice(0, MAX_ROWS).map((row) => toDto(row, names)),
    counts: countsOf(rows),
    totals,
    truncated: shown.length > MAX_ROWS,
    canEdit: crewAllows(ctx, siteId ? crewAtSite(access, siteId) : access, 'attendance:edit'),
    people: peopleRows.map((row) => ({ id: row.id, name: personName(row), number: row.number })),
    today: todayInZone(zone),
  };
});

/** One person's events (the Attendance tab), the last 90 days. */
export const readPersonAttendance = scoped(async function readPersonAttendance(
  ctx: DomainContext,
  personId: string,
): Promise<{
  readonly events: readonly AttendanceEventDto[];
  readonly counts: PersonCount | null;
  readonly from: string;
  readonly to: string;
  readonly canEdit: boolean;
}> {
  const access = await requireCrew(ctx, 'attendance:read');
  if (!isUuid(personId)) throw notFound('That person');
  const siteList = await sitesInScope(ctx, access);
  const to = todayInZone(siteList[0]?.timezone ?? 'UTC');
  const from = addDays(to, -89);
  const rows = await loadEvents(ctx, { siteIds: siteList.map((site) => site.id), from, to, personId });
  const names = await userNames(
    db,
    rows.flatMap((row) => [row.excusedBy, row.voidedBy, row.createdBy]),
  );
  return {
    events: rows.map((row) => toDto(row, names)),
    counts: countsOf(rows)[0] ?? null,
    from,
    to,
    canEdit: true,
  };
});

async function loadEvent(ctx: DomainContext, access: CrewAccess, eventId: string) {
  if (!isUuid(eventId)) throw notFound('That event');
  const [row] = await db
    .select()
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, ctx.orgId),
        eq(attendanceEvents.id, eventId),
        isNull(attendanceEvents.deletedAt),
      ),
    );
  if (!row) throw notFound('That event');
  if (!seesSite(access, row.siteId)) throw forbidden('You can change attendance only for your own sites.');
  return row;
}

const needReason = (value: string, what: string) => {
  const reason = value.trim();
  if (reason.length < 3)
    throw invalid(`Say why you are ${what}.`, { reason: 'Type a reason of at least 3 letters.' });
  return reason.slice(0, 500);
};

export const excuseEvent = scoped(async function excuseEvent(
  ctx: DomainContext,
  input: {
    readonly eventId: string;
    readonly excused: boolean;
    readonly reason?: string | null;
    readonly version?: number | null;
  },
): Promise<{ readonly version: number }> {
  const access = await requireCrew(ctx, 'attendance:edit');
  const row = await loadEvent(ctx, access, input.eventId);
  assertVersion(row.version, input.version);
  if (row.voidedAt) throw conflict('This event was voided. There is nothing to excuse.');
  const reason = input.excused ? needReason(input.reason ?? '', 'excusing it') : null;
  return inTx(async (tx) => {
    const now = new Date();
    const [saved] = await tx
      .update(attendanceEvents)
      .set({
        excused: input.excused,
        excuseReason: reason,
        excusedBy: input.excused ? ctx.userId : null,
        excusedAt: input.excused ? now : null,
        decidedBy: ctx.userId,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(attendanceEvents.orgId, ctx.orgId),
          eq(attendanceEvents.id, row.id),
          eq(attendanceEvents.version, row.version),
        ),
      )
      .returning({ version: attendanceEvents.version });
    if (!saved) throw conflict('Someone else changed this event. Here is the new one.');
    await logActivity(tx, ctx, {
      verb: input.excused ? 'attendance.excused' : 'attendance.unexcused',
      entityType: 'person',
      entityId: row.personId,
      before: {
        eventId: row.id,
        kind: row.kind,
        workDate: row.workDate,
        excused: row.excused,
        reason: row.excuseReason,
      },
      after: { excused: input.excused, reason },
    });
    return { version: saved.version };
  });
});

export const voidEvent = scoped(async function voidEvent(
  ctx: DomainContext,
  input: { readonly eventId: string; readonly reason: string; readonly version?: number | null },
): Promise<{ readonly voided: true }> {
  const access = await requireCrew(ctx, 'attendance:edit');
  const row = await loadEvent(ctx, access, input.eventId);
  assertVersion(row.version, input.version);
  if (row.voidedAt) throw conflict('This event is already voided.');
  const reason = needReason(input.reason, 'voiding it');
  await inTx(async (tx) => {
    const now = new Date();
    await tx
      .update(attendanceEvents)
      .set({
        voidedAt: now,
        voidedBy: ctx.userId,
        voidReason: reason,
        decidedBy: ctx.userId,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(and(eq(attendanceEvents.orgId, ctx.orgId), eq(attendanceEvents.id, row.id)));
    await logActivity(tx, ctx, {
      verb: 'attendance.voided',
      entityType: 'person',
      entityId: row.personId,
      before: { eventId: row.id, kind: row.kind, workDate: row.workDate, minutes: row.minutes },
      after: { reason },
    });
    // A voided called out may bring back the no call no show it was holding off.
    if (row.kind === 'called_out')
      await recomputeIfWorked(tx, ctx.orgId, row.siteId, row.workDate, row.personId);
  });
  return { voided: true };
});

async function recomputeIfWorked(
  tx: Parameters<typeof recomputeAttendanceDay>[0],
  orgId: string,
  siteId: string,
  workDate: string,
  personId: string,
) {
  const [site] = await tx
    .select({ last: sites.lastRolloverDate })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  if (site?.last && workDate <= site.last)
    await recomputeAttendanceDay(tx, orgId, siteId, workDate, { personIds: [personId] });
}

interface ShiftPick {
  readonly shiftId: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly timezone: string;
  readonly workDate: string;
  readonly startAt: Date;
  readonly endAt: Date;
}

async function sentShift(
  personId: string,
  orgId: string,
  where: { shiftId?: string | null; workDate?: string | null },
): Promise<ShiftPick | null> {
  const [row] = await db
    .select({
      shiftId: publishedShifts.shiftId,
      siteId: publishedShifts.siteId,
      siteName: sites.name,
      timezone: sites.timezone,
      workDate: publishedShifts.workDate,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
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
    .where(
      and(
        eq(publishedAssignments.orgId, orgId),
        eq(publishedAssignments.personId, personId),
        eq(publishedShifts.status, 'active'),
        where.shiftId ? eq(publishedShifts.shiftId, where.shiftId) : undefined,
        where.workDate ? eq(publishedShifts.workDate, where.workDate) : undefined,
      ),
    )
    .orderBy(asc(publishedShifts.startAt))
    .limit(1);
  return row ?? null;
}

async function insertCalledOut(
  ctx: DomainContext,
  personId: string,
  shift: ShiftPick,
  note: string | null,
): Promise<{ readonly id: string }> {
  return inTx(async (tx) => {
    const [existing] = await tx
      .select({ id: attendanceEvents.id })
      .from(attendanceEvents)
      .where(
        and(
          eq(attendanceEvents.orgId, ctx.orgId),
          eq(attendanceEvents.personId, personId),
          eq(attendanceEvents.shiftId, shift.shiftId),
          eq(attendanceEvents.kind, 'called_out'),
          isNull(attendanceEvents.deletedAt),
          isNull(attendanceEvents.voidedAt),
        ),
      );
    if (existing) throw conflict('This person is already marked as called out for that shift.');
    const [made] = await tx
      .insert(attendanceEvents)
      .values({
        orgId: ctx.orgId,
        personId,
        siteId: shift.siteId,
        workDate: shift.workDate,
        shiftId: shift.shiftId,
        shiftStart: shift.startAt,
        shiftEnd: shift.endAt,
        kind: 'called_out',
        source: 'manual',
        note,
        createdBy: ctx.userId,
      })
      .returning({ id: attendanceEvents.id });
    await logActivity(tx, ctx, {
      verb: 'attendance.called_out',
      entityType: 'person',
      entityId: personId,
      after: { eventId: made!.id, workDate: shift.workDate, shiftId: shift.shiftId, note },
    });
    await recomputeIfWorked(tx, ctx.orgId, shift.siteId, shift.workDate, personId);
    return { id: made!.id };
  });
}

/** A supervisor marks a scheduled person as called out (from Today, the person page or Attendance). */
export const markCalledOut = scoped(async function markCalledOut(
  ctx: DomainContext,
  input: {
    readonly personId: string;
    readonly workDate: string;
    readonly shiftId?: string | null;
    readonly note?: string | null;
  },
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'attendance:edit');
  if (!isUuid(input.personId)) throw notFound('That person');
  if (!isRealDate(input.workDate)) throw invalid('Pick the day of the shift.');
  const shift = await sentShift(input.personId, ctx.orgId, {
    shiftId: input.shiftId && isUuid(input.shiftId) ? input.shiftId : null,
    workDate: input.workDate,
  });
  if (!shift) throw invalid('This person has no shift that day, so there is nothing to call out of.');
  if (!seesSite(access, shift.siteId)) throw forbidden('You can change attendance only for your own sites.');
  return insertCalledOut(ctx, input.personId, shift, cleanText(input.note)?.slice(0, 500) ?? null);
});

/** "I will miss my shift" in My work: before the shift starts, writes called out and tells the supervisors. */
export const reportMissedShift = scoped(async function reportMissedShift(
  ctx: DomainContext,
  input: { readonly shiftId: string; readonly note?: string | null },
): Promise<{ readonly id: string }> {
  const access = await requireSelf(ctx);
  if (!isUuid(input.shiftId)) throw notFound('That shift');
  const shift = await sentShift(access.linkedPersonId, ctx.orgId, { shiftId: input.shiftId });
  if (!shift) throw notFound('That shift');
  if (shift.startAt.getTime() <= Date.now())
    throw conflict('This shift has already started. Call your supervisor now.');
  const note = cleanText(input.note)?.slice(0, 500) ?? null;
  const made = await insertCalledOut(ctx, access.linkedPersonId, shift, note);
  const [person] = await db
    .select({ firstName: people.firstName, lastName: people.lastName, preferredName: people.preferredName })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, access.linkedPersonId)));
  const to = await decidersFor(db, ctx.orgId, shift.siteId, ctx.userId);
  await addNotices(
    db,
    ctx.orgId,
    to.map((userId) => ({
      userId,
      kind: 'called_out' as const,
      params: {
        name: person ? personName(person) : ctx.userName,
        date: shift.workDate,
        time: `${formatClock(shift.startAt, shift.timezone)} to ${formatClock(shift.endAt, shift.timezone)}`,
        siteName: shift.siteName,
        note,
      },
      url: `/today?site=${shift.siteId}`,
      subject: noticeSubject('called_out', access.linkedPersonId, shift.workDate),
    })),
  );
  return made;
});

/** Called out rows for a set of people on one day (the today board). */
export const calledOutOn = scoped(async function calledOutOn(
  orgId: string,
  siteId: string,
  workDate: string,
): Promise<Map<string, { readonly note: string | null }>> {
  const rows = await db
    .select({ personId: attendanceEvents.personId, note: attendanceEvents.note })
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, orgId),
        eq(attendanceEvents.siteId, siteId),
        eq(attendanceEvents.workDate, workDate),
        eq(attendanceEvents.kind, 'called_out'),
        isNull(attendanceEvents.deletedAt),
        isNull(attendanceEvents.voidedAt),
      ),
    );
  return new Map(rows.map((row) => [row.personId, { note: row.note }]));
});

/** My shifts I already said I will miss (My work). */
export const myCalledOutShifts = scoped(async function myCalledOutShifts(
  orgId: string,
  personId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ shiftId: attendanceEvents.shiftId })
    .from(attendanceEvents)
    .where(
      and(
        eq(attendanceEvents.orgId, orgId),
        eq(attendanceEvents.personId, personId),
        eq(attendanceEvents.kind, 'called_out'),
        isNull(attendanceEvents.deletedAt),
        isNull(attendanceEvents.voidedAt),
        isNotNull(attendanceEvents.shiftId),
      ),
    );
  return new Set(rows.map((row) => row.shiftId!));
});

/** GET /api/v1/export/attendance.csv: the events of the filters, one row each. */
export const exportAttendanceCsv = scoped(async function exportAttendanceCsv(
  ctx: DomainContext,
  filters: AttendanceFilters,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const access = await requireCrew(ctx, 'export:run');
  const dto = await readAttendance(ctx, { ...filters, state: filters.state ?? 'all' });
  if (dto.events.some((row) => !seesSite(access, row.siteId)))
    throw forbidden('You can export attendance only for your own sites.');
  const headers = [
    'work_date',
    'employee_number',
    'name',
    'site',
    'kind',
    'minutes',
    'shift',
    'excused',
    'excuse_reason',
    'voided',
    'void_reason',
    'note',
    'source',
  ];
  const rows = dto.events.map((event) => [
    event.workDate,
    event.number,
    event.name,
    event.siteName,
    event.kind,
    event.minutes,
    event.shiftText ?? '',
    event.excused ? 'yes' : 'no',
    event.excuseReason ?? '',
    event.voided ? 'yes' : 'no',
    event.voidReason ?? '',
    event.note ?? '',
    event.source,
  ]);
  return { fileName: exportFileName('attendance', ctx.orgSlug, dto.from, dto.to), csv: toCsv(headers, rows) };
});
