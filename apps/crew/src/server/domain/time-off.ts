/**
 * Time off requests (docs/crew/SPEC.md 4.8 and 6.1 `/time-off`, `/me`): ask (a person for themselves
 * in My work, or a supervisor for someone, with "approve it now"), preview (the work days and hours it
 * uses, the balance after, and the shifts it would clear), approve or decline (`timeoff:decide` within
 * the supervisor's sites), and cancel. Approving a type that uses a balance writes one `used` row per
 * day; cancelling an approved request writes them back. Approving can take the person off the shifts it
 * covers from today on (the slots stay open and a published week says "Changed since publish"). Time
 * off in a week already approved for payroll is refused until payroll reopens it. Every change is logged
 * and the person or the supervisors get a notice.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewForAction } from '@kitstak/crew-bridge';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { shiftAssignments, shifts, timeOffLedger, timeOffRequests, timeOffTypes } from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { addDays, formatDate, isRealDate } from '@/lib/dates';
import { MAX_REQUEST_DAYS, totalMinutes, usedRows, type PlannedDay } from '@/lib/time-off';
import { hoursText } from '@/lib/time/round';
import { formatClock } from '@/lib/time/zone';
import { logActivity } from './activity';
import { canManageOwnRecord, crewAccessFor, type CrewAccess } from './access';
import { decidersFor } from './deciders';
import { addNotices, noticeSubject } from './notices';
import { markChanged } from './schedule-core';
import {
  afterTimeOffChange,
  approvedWeeksIn,
  lockTimeOffWeeks,
  balanceOne,
  ensureTimeOffTypes,
  personBasis,
  planDaysFor,
  shiftsToClear,
  type PersonBasis,
  type TimeOffRequestRecord,
  type TimeOffTypeRecord,
} from './time-off-core';
import { assertVersion, cleanText, inTx, isUuid, todayInZone, type DomainContext } from './_shared';

export interface TimeOffAskInput {
  /** Leave out to ask for yourself. */
  readonly personId?: string | null;
  readonly typeId: string;
  readonly startDate: string;
  readonly endDate: string;
  /** Null for full days. */
  readonly minutesPerDay?: number | null;
  readonly reason?: string | null;
  /** A supervisor entering it for someone may approve it in the same step. */
  readonly approveNow?: boolean;
  readonly clearShifts?: boolean;
}

export interface ClearShiftDto {
  readonly shiftId: string;
  readonly assignmentId: string;
  readonly workDate: string;
  readonly time: string;
}

export interface TimeOffPreview {
  readonly personName: string;
  readonly typeName: string;
  readonly usesBalance: boolean;
  readonly paid: boolean;
  readonly days: readonly PlannedDay[];
  readonly totalMinutes: number;
  readonly balanceBefore: number | null;
  readonly balanceAfter: number | null;
  readonly shifts: readonly ClearShiftDto[];
  readonly lockedWeeks: readonly string[];
  readonly overlaps: number;
}

const siteAllowed = (access: CrewAccess, siteId: string) =>
  !access.siteIds || access.siteIds.includes(siteId);

/** Who the request is for, and whether the actor decides it or asks for themselves. */
async function resolveTarget(
  ctx: DomainContext,
  personId: string | null | undefined,
): Promise<{ person: PersonBasis; access: CrewAccess; deciding: boolean }> {
  const access = crewForAction(await crewAccessFor(ctx), 'timeoff:decide');
  const id = personId || access.linkedPersonId;
  if (!id || !isUuid(id))
    throw forbidden('Your login is not linked to a person in Crew yet. Ask your supervisor to link it.');
  const person = await personBasis(db, ctx.orgId, id);
  if (!person) throw notFound('That person');
  const own = person.id === access.linkedPersonId;
  const mayDecide = crewAllows(ctx, access, 'timeoff:decide') && siteAllowed(access, person.homeSiteId);
  if (!own && !mayDecide) throw forbidden('You can enter time off only for people at your own sites.');
  return { person, access, deciding: mayDecide && !own };
}

async function loadType(executor: Executor, orgId: string, typeId: string): Promise<TimeOffTypeRecord> {
  const types = await ensureTimeOffTypes(executor, orgId);
  const type = types.find((entry) => entry.id === typeId);
  if (!type) throw invalid('Pick a kind of time off.', { typeId: 'Pick a kind of time off.' });
  return type;
}

function checkDates(startDate: string, endDate: string, today: string, deciding: boolean): void {
  if (!isRealDate(startDate) || !isRealDate(endDate))
    throw invalid('Pick the first and last day off.', { startDate: 'Pick a day.' });
  if (endDate < startDate)
    throw invalid('The last day comes before the first day.', {
      endDate: 'Pick a day on or after the first day.',
    });
  if (Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86_400_000) >= MAX_REQUEST_DAYS)
    throw invalid('Ask for about three months at most at a time.', { endDate: 'Pick an earlier last day.' });
  const earliest = addDays(today, deciding ? -60 : -14);
  if (startDate < earliest)
    throw invalid(
      deciding
        ? 'Time off can go back 60 days at most.'
        : 'You can ask for time off up to 14 days back. For older days ask your supervisor.',
      { startDate: 'Pick a later day.' },
    );
  if (endDate > addDays(today, 400))
    throw invalid('That is more than a year away.', { endDate: 'Pick an earlier day.' });
}

function checkMinutes(minutesPerDay: number | null | undefined): number | null {
  if (minutesPerDay === null || minutesPerDay === undefined) return null;
  if (!Number.isInteger(minutesPerDay) || minutesPerDay < 15 || minutesPerDay > 1440)
    throw invalid('Hours per day must be between 0.25 and 24.', {
      minutesPerDay: 'Type hours between 0.25 and 24.',
    });
  return minutesPerDay;
}

async function overlapping(
  executor: Executor,
  orgId: string,
  personId: string,
  startDate: string,
  endDate: string,
  exceptId?: string,
): Promise<TimeOffRequestRecord[]> {
  const rows = await executor
    .select()
    .from(timeOffRequests)
    .where(
      and(
        eq(timeOffRequests.orgId, orgId),
        eq(timeOffRequests.personId, personId),
        inArray(timeOffRequests.status, ['pending', 'approved']),
      ),
    );
  return rows.filter((row) => row.id !== exceptId && row.startDate <= endDate && startDate <= row.endDate);
}

async function clearList(
  executor: Executor,
  orgId: string,
  person: PersonBasis,
  startDate: string,
  endDate: string,
): Promise<ClearShiftDto[]> {
  const today = todayInZone(person.timezone);
  const rows = await shiftsToClear(executor, orgId, person, startDate, endDate, today);
  return rows.map((row) => ({
    shiftId: row.shiftId,
    assignmentId: row.assignmentId,
    workDate: row.workDate,
    time: `${formatClock(row.startAt, person.timezone)} to ${formatClock(row.endAt, person.timezone)}`,
  }));
}

/** What a request would use. Writes nothing. */
export const previewTimeOff = scoped(async function previewTimeOff(
  ctx: DomainContext,
  input: TimeOffAskInput,
): Promise<TimeOffPreview> {
  const { person, deciding } = await resolveTarget(ctx, input.personId);
  const today = todayInZone(person.timezone);
  checkDates(input.startDate, input.endDate, today, deciding);
  const minutesPerDay = checkMinutes(input.minutesPerDay);
  const type = await loadType(db, ctx.orgId, input.typeId);
  const days = await planDaysFor(db, ctx.orgId, person, {
    startDate: input.startDate,
    endDate: input.endDate,
    minutesPerDay,
  });
  const total = totalMinutes(days);
  const before = type.usesBalance ? await balanceOne(db, ctx.orgId, person.id, type.id) : null;
  return {
    personName: person.name,
    typeName: type.name,
    usesBalance: type.usesBalance,
    paid: type.paid,
    days,
    totalMinutes: total,
    balanceBefore: before,
    balanceAfter: before === null ? null : before - total,
    shifts: await clearList(db, ctx.orgId, person, input.startDate, input.endDate),
    lockedWeeks: await approvedWeeksIn(db, ctx.orgId, person, input.startDate, input.endDate),
    overlaps: (await overlapping(db, ctx.orgId, person.id, input.startDate, input.endDate)).length,
  };
});

const noticeParams = (
  row: Pick<TimeOffRequestRecord, 'startDate' | 'endDate' | 'totalMinutes'>,
  type: Pick<TimeOffTypeRecord, 'name'>,
  extra: Record<string, unknown> = {},
) => ({
  startDate: row.startDate,
  endDate: row.endDate,
  typeName: type.name,
  hours: row.totalMinutes > 0 ? hoursText(row.totalMinutes) : '',
  ...extra,
});

/** Approves inside a transaction: the days again from today's schedule, used rows, cleared shifts, rebuilds. */
async function approveInTx(
  tx: Executor,
  ctx: DomainContext,
  row: TimeOffRequestRecord,
  person: PersonBasis,
  type: TimeOffTypeRecord,
  options: { readonly clearShifts: boolean; readonly note: string | null },
): Promise<{ readonly clearedShifts: number; readonly days: number; readonly totalMinutes: number }> {
  await lockTimeOffWeeks(tx, ctx.orgId, person, row.startDate, row.endDate);
  const locked = await approvedWeeksIn(tx, ctx.orgId, person, row.startDate, row.endDate);
  if (locked.length > 0)
    throw conflict(
      `The week of ${formatDate(locked[0]!)} is approved for payroll, so it is locked. Ask payroll to reopen it first.`,
    );
  const days = await planDaysFor(tx, ctx.orgId, person, {
    startDate: row.startDate,
    endDate: row.endDate,
    minutesPerDay: row.minutesPerDay,
  });
  const total = totalMinutes(days);
  let cleared = 0;
  // Part of a day off keeps the person on the shift: they still work the rest of it.
  if (options.clearShifts && row.minutesPerDay === null) {
    const today = todayInZone(person.timezone);
    const rows = await shiftsToClear(tx, ctx.orgId, person, row.startDate, row.endDate, today);
    if (rows.length > 0) {
      const now = new Date();
      await tx
        .update(shiftAssignments)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(shiftAssignments.orgId, ctx.orgId),
            inArray(
              shiftAssignments.id,
              rows.map((shift) => shift.assignmentId),
            ),
            isNull(shiftAssignments.deletedAt),
          ),
        );
      const weekRows = await tx
        .selectDistinct({ siteId: shifts.siteId, weekStart: shifts.weekStart })
        .from(shifts)
        .where(
          and(
            eq(shifts.orgId, ctx.orgId),
            inArray(shifts.id, [...new Set(rows.map((shift) => shift.shiftId))]),
          ),
        );
      const weeks = weekRows;
      for (const week of weeks) await markChanged(tx, ctx.orgId, week.siteId, week.weekStart);
      cleared = rows.length;
    }
  }
  const now = new Date();
  const [saved] = await tx
    .update(timeOffRequests)
    .set({
      status: 'approved',
      decidedBy: ctx.userId,
      decidedAt: now,
      days,
      totalMinutes: total,
      clearedShifts: cleared,
      declineReason: options.note,
      version: row.version + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(timeOffRequests.orgId, ctx.orgId),
        eq(timeOffRequests.id, row.id),
        eq(timeOffRequests.version, row.version),
        eq(timeOffRequests.status, 'pending'),
      ),
    )
    .returning();
  if (!saved) throw conflict('Someone else decided this request. Here is the new one.');
  if (type.usesBalance) {
    const used = usedRows(days);
    if (used.length > 0)
      await tx.insert(timeOffLedger).values(
        used.map((entry) => ({
          orgId: ctx.orgId,
          personId: person.id,
          typeId: type.id,
          entryDate: entry.date,
          minutes: entry.minutes,
          reason: 'used',
          requestId: row.id,
          createdBy: ctx.userId,
        })),
      );
  }
  await afterTimeOffChange(tx, ctx.orgId, person, row.startDate, row.endDate);
  await logActivity(tx, ctx, {
    verb: 'timeoff.approved',
    entityType: 'person',
    entityId: person.id,
    after: {
      requestId: row.id,
      type: type.code,
      startDate: row.startDate,
      endDate: row.endDate,
      minutes: total,
      days: days.length,
      clearedShifts: cleared,
    },
  });
  if (person.userId && person.userId !== ctx.userId) {
    await addNotices(tx, ctx.orgId, [
      {
        userId: person.userId,
        kind: 'time_off_approved',
        params: noticeParams({ ...row, totalMinutes: total }, type, { note: options.note }),
        url: '/me',
        subject: noticeSubject('time_off', row.id),
      },
    ]);
  }
  return { clearedShifts: cleared, days: days.length, totalMinutes: total };
}

export const requestTimeOff = scoped(async function requestTimeOff(
  ctx: DomainContext,
  input: TimeOffAskInput,
): Promise<{ readonly id: string; readonly status: 'pending' | 'approved'; readonly clearedShifts: number }> {
  const { person, deciding: forSomeone } = await resolveTarget(ctx, input.personId);
  if (person.status === 'ended') throw invalid('This person has ended. Time off is for current people.');
  const today = todayInZone(person.timezone);
  checkDates(input.startDate, input.endDate, today, forSomeone);
  const minutesPerDay = checkMinutes(input.minutesPerDay);
  const reason = cleanText(input.reason)?.slice(0, 500) ?? null;
  return inTx(async (tx) => {
    // Before the first write, so it cannot deadlock with an approval.
    if (input.approveNow && forSomeone)
      await lockTimeOffWeeks(tx, ctx.orgId, person, input.startDate, input.endDate);
    const type = await loadType(tx, ctx.orgId, input.typeId);
    if ((await overlapping(tx, ctx.orgId, person.id, input.startDate, input.endDate)).length > 0)
      throw conflict(
        forSomeone
          ? 'This person already has time off asked for or approved on some of those days.'
          : 'You already asked for time off on some of those days. Cancel that one first, or pick other days.',
      );
    const days = await planDaysFor(tx, ctx.orgId, person, {
      startDate: input.startDate,
      endDate: input.endDate,
      minutesPerDay,
    });
    const [made] = await tx
      .insert(timeOffRequests)
      .values({
        orgId: ctx.orgId,
        personId: person.id,
        typeId: type.id,
        startDate: input.startDate,
        endDate: input.endDate,
        minutesPerDay,
        reason,
        requestedBy: ctx.userId,
        days,
        totalMinutes: totalMinutes(days),
      })
      .returning();
    await logActivity(tx, ctx, {
      verb: 'timeoff.asked',
      entityType: 'person',
      entityId: person.id,
      after: {
        requestId: made!.id,
        type: type.code,
        startDate: input.startDate,
        endDate: input.endDate,
        minutesPerDay,
        forSomeone,
      },
    });
    if (input.approveNow && forSomeone) {
      const result = await approveInTx(tx, ctx, made!, person, type, {
        clearShifts: input.clearShifts !== false,
        note: null,
      });
      return { id: made!.id, status: 'approved' as const, clearedShifts: result.clearedShifts };
    }
    const to = await decidersFor(tx, ctx.orgId, person.homeSiteId, ctx.userId);
    await addNotices(
      tx,
      ctx.orgId,
      to.map((userId) => ({
        userId,
        kind: 'time_off_asked' as const,
        params: noticeParams(made!, type, { name: person.name }),
        url: '/time-off',
        subject: noticeSubject('time_off', made!.id),
      })),
    );
    return { id: made!.id, status: 'pending' as const, clearedShifts: 0 };
  });
});

async function loadRequest(
  executor: Executor,
  orgId: string,
  requestId: string,
): Promise<TimeOffRequestRecord> {
  if (!isUuid(requestId)) throw notFound('That request');
  const [row] = await executor
    .select()
    .from(timeOffRequests)
    .where(and(eq(timeOffRequests.orgId, orgId), eq(timeOffRequests.id, requestId)));
  if (!row) throw notFound('That request');
  return row;
}

export const decideTimeOff = scoped(async function decideTimeOff(
  ctx: DomainContext,
  input: {
    readonly requestId: string;
    readonly approve: boolean;
    readonly note?: string | null;
    readonly clearShifts?: boolean;
    readonly version?: number | null;
  },
): Promise<{ readonly status: 'approved' | 'declined'; readonly clearedShifts: number }> {
  const access = crewForAction(await crewAccessFor(ctx), 'timeoff:decide');
  if (!crewAllows(ctx, access, 'timeoff:decide'))
    throw forbidden('Your Crew role cannot decide time off. Ask a supervisor.');
  const row = await loadRequest(db, ctx.orgId, input.requestId);
  assertVersion(row.version, input.version);
  if (row.status !== 'pending') throw conflict('This request was already decided.');
  const person = await personBasis(db, ctx.orgId, row.personId);
  if (!person) throw notFound('That person');
  if (!siteAllowed(access, person.homeSiteId))
    throw forbidden('You can decide time off only for people at your own sites.');
  if (access.linkedPersonId === person.id && !canManageOwnRecord(access, 'timeoff:decide', person.homeSiteId))
    throw forbidden('Someone else decides your own time off.');
  const note = cleanText(input.note)?.slice(0, 500) ?? null;
  return inTx(async (tx) => {
    const [type] = await tx
      .select()
      .from(timeOffTypes)
      .where(and(eq(timeOffTypes.orgId, ctx.orgId), eq(timeOffTypes.id, row.typeId)));
    if (!type) throw notFound('That kind of time off');
    if (input.approve) {
      const result = await approveInTx(tx, ctx, row, person, type, {
        clearShifts: input.clearShifts !== false,
        note,
      });
      return { status: 'approved' as const, clearedShifts: result.clearedShifts };
    }
    if (!note || note.length < 3)
      throw invalid('Say why you are declining, so they know what to do next.', {
        note: 'Type a reason of at least 3 letters.',
      });
    const now = new Date();
    const [saved] = await tx
      .update(timeOffRequests)
      .set({
        status: 'declined',
        decidedBy: ctx.userId,
        decidedAt: now,
        declineReason: note,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(timeOffRequests.orgId, ctx.orgId),
          eq(timeOffRequests.id, row.id),
          eq(timeOffRequests.version, row.version),
          eq(timeOffRequests.status, 'pending'),
        ),
      )
      .returning({ id: timeOffRequests.id });
    if (!saved) throw conflict('Someone else decided this request. Here is the new one.');
    await logActivity(tx, ctx, {
      verb: 'timeoff.declined',
      entityType: 'person',
      entityId: person.id,
      after: {
        requestId: row.id,
        type: type.code,
        startDate: row.startDate,
        endDate: row.endDate,
        reason: note,
      },
    });
    if (person.userId && person.userId !== ctx.userId)
      await addNotices(tx, ctx.orgId, [
        {
          userId: person.userId,
          kind: 'time_off_declined',
          params: noticeParams(row, type, { note }),
          url: '/me',
          subject: noticeSubject('time_off', row.id),
        },
      ]);
    return { status: 'declined' as const, clearedShifts: 0 };
  });
});

/**
 * Cancel: the person cancels their own waiting request, or an approved one that has not started yet;
 * a supervisor (their sites) cancels any waiting or approved one, with a reason when it was approved.
 * Cancelling an approved request gives the balance back and the shifts it cleared stay open.
 */
export const cancelTimeOff = scoped(async function cancelTimeOff(
  ctx: DomainContext,
  input: { readonly requestId: string; readonly reason?: string | null },
): Promise<{ readonly status: 'cancelled' }> {
  const access = crewForAction(await crewAccessFor(ctx), 'timeoff:decide');
  const row = await loadRequest(db, ctx.orgId, input.requestId);
  if (row.status !== 'pending' && row.status !== 'approved')
    throw conflict('This request is already closed.');
  const person = await personBasis(db, ctx.orgId, row.personId);
  if (!person) throw notFound('That person');
  const own = access.linkedPersonId === person.id;
  const mayDecide = crewAllows(ctx, access, 'timeoff:decide') && siteAllowed(access, person.homeSiteId);
  const today = todayInZone(person.timezone);
  if (!mayDecide) {
    if (!own) throw forbidden('You can cancel only your own time off.');
    if (row.status === 'approved' && row.startDate <= today)
      throw conflict('This time off has started. Ask your supervisor to change it.');
  }
  const reason = cleanText(input.reason)?.slice(0, 500) ?? null;
  if (row.status === 'approved' && !own && (!reason || reason.length < 3))
    throw invalid('Say why you are cancelling approved time off.', {
      reason: 'Type a reason of at least 3 letters.',
    });
  await inTx(async (tx) => {
    const [type] = await tx
      .select()
      .from(timeOffTypes)
      .where(and(eq(timeOffTypes.orgId, ctx.orgId), eq(timeOffTypes.id, row.typeId)));
    if (row.status === 'approved') {
      await lockTimeOffWeeks(tx, ctx.orgId, person, row.startDate, row.endDate);
      const locked = await approvedWeeksIn(tx, ctx.orgId, person, row.startDate, row.endDate);
      if (locked.length > 0)
        throw conflict(
          `The week of ${formatDate(locked[0]!)} is approved for payroll, so it is locked. Ask payroll to reopen it first.`,
        );
    }
    const now = new Date();
    const [saved] = await tx
      .update(timeOffRequests)
      .set({
        status: 'cancelled',
        cancelledBy: ctx.userId,
        cancelledAt: now,
        declineReason: reason ?? row.declineReason,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(timeOffRequests.orgId, ctx.orgId),
          eq(timeOffRequests.id, row.id),
          eq(timeOffRequests.status, row.status),
        ),
      )
      .returning({ id: timeOffRequests.id });
    if (!saved) throw conflict('Someone else changed this request. Here is the new one.');
    if (row.status === 'approved') {
      const used = await tx
        .select({
          entryDate: timeOffLedger.entryDate,
          minutes: timeOffLedger.minutes,
          typeId: timeOffLedger.typeId,
        })
        .from(timeOffLedger)
        .where(
          and(
            eq(timeOffLedger.orgId, ctx.orgId),
            eq(timeOffLedger.requestId, row.id),
            eq(timeOffLedger.reason, 'used'),
          ),
        );
      const net = new Map<string, { date: string; typeId: string; minutes: number }>();
      for (const entry of used) {
        const key = `${entry.entryDate}|${entry.typeId}`;
        net.set(key, {
          date: entry.entryDate,
          typeId: entry.typeId,
          minutes: (net.get(key)?.minutes ?? 0) + entry.minutes,
        });
      }
      const back = [...net.values()].filter((entry) => entry.minutes !== 0);
      if (back.length > 0)
        await tx.insert(timeOffLedger).values(
          back.map((entry) => ({
            orgId: ctx.orgId,
            personId: person.id,
            typeId: entry.typeId,
            entryDate: entry.date,
            minutes: -entry.minutes,
            reason: 'used',
            requestId: row.id,
            note: 'Cancelled, hours given back',
            createdBy: ctx.userId,
          })),
        );
      await afterTimeOffChange(tx, ctx.orgId, person, row.startDate, row.endDate);
    }
    await logActivity(tx, ctx, {
      verb: 'timeoff.cancelled',
      entityType: 'person',
      entityId: person.id,
      before: { requestId: row.id, status: row.status, startDate: row.startDate, endDate: row.endDate },
      after: { reason },
    });
    if (!own && person.userId && person.userId !== ctx.userId && type)
      await addNotices(tx, ctx.orgId, [
        {
          userId: person.userId,
          kind: 'time_off_cancelled',
          params: noticeParams(row, type, { name: ctx.userName, note: reason }),
          url: '/me',
          subject: noticeSubject('time_off', row.id),
        },
      ]);
  });
  return { status: 'cancelled' };
});

/** The newest requests of one person (My work, the person page). */
export async function requestsOf(executor: Executor, orgId: string, personId: string, limit = 20) {
  return executor
    .select({
      request: timeOffRequests,
      typeName: timeOffTypes.name,
      typeCode: timeOffTypes.code,
      color: timeOffTypes.color,
      usesBalance: timeOffTypes.usesBalance,
    })
    .from(timeOffRequests)
    .innerJoin(
      timeOffTypes,
      and(eq(timeOffTypes.orgId, timeOffRequests.orgId), eq(timeOffTypes.id, timeOffRequests.typeId)),
    )
    .where(and(eq(timeOffRequests.orgId, orgId), eq(timeOffRequests.personId, personId)))
    .orderBy(desc(timeOffRequests.startDate))
    .limit(limit);
}
