/**
 * Shared pieces of the schedule domain (docs/crew/SPEC.md 4, 5.3): site access, the week row,
 * "changed since publish", a person's shifts around a date, the assignment warnings and the one
 * place an assignment is written. Not an entry point: callers check the role first.
 */
import 'server-only';
import { approvedTimeOffBetween } from './time-off-days';
import { clearanceFor, clearanceKey } from './skills-core';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  areas,
  people,
  publishedAssignments,
  publishedShifts,
  scheduleWeeks,
  shiftAssignments,
  shiftTemplates,
  shifts,
  siteRules,
  sites,
} from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { addDays } from '@/lib/dates';
import {
  assignmentWarnings,
  DEFAULT_WEEKLY_LIMIT_MINUTES,
  isReason,
  needsReason,
  type PersonShift,
  type ScheduleWarning,
} from '@/lib/schedule';
import { accessDenied, type CrewAccess } from './access';
import { isUuid, type DomainContext } from './_shared';
import { siteInScope } from './people';
import type { RawShift } from './schedule-dto';
import { availabilityWarning, availabilityWarnings, loadAvailability, siteZone } from './availability';

export type SiteRecord = typeof sites.$inferSelect;
export type ShiftRecord = typeof shifts.$inferSelect;
export type WeekRecord = typeof scheduleWeeks.$inferSelect;

export async function loadSite(executor: Executor, orgId: string, siteId: string): Promise<SiteRecord> {
  if (!isUuid(siteId)) throw notFound('That site');
  const [site] = await executor
    .select()
    .from(sites)
    .where(
      and(eq(sites.orgId, orgId), eq(sites.id, siteId), isNull(sites.deletedAt), isNull(sites.archivedAt)),
    );
  if (!site) throw notFound('That site');
  return site;
}

/** Throws unless a supervisor's sites hold the site. Other roles pass (their role check came first). */
export function requireSiteScope(access: CrewAccess, siteId: string): void {
  if (!siteInScope(access, siteId)) throw accessDenied(access.role);
}

/** The week row, made as a draft when it is not there yet. Locked for the rest of the transaction. */
export async function ensureWeek(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
  isSample = false,
): Promise<WeekRecord> {
  await tx
    .insert(scheduleWeeks)
    .values({ orgId, siteId, weekStart, isSample })
    .onConflictDoNothing({ target: [scheduleWeeks.orgId, scheduleWeeks.siteId, scheduleWeeks.weekStart] });
  const [week] = await tx
    .select()
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, siteId),
        eq(scheduleWeeks.weekStart, weekStart),
      ),
    )
    .for('update');
  if (!week) throw new Error('The schedule week could not be made.');
  return week;
}

export async function lockWeek(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<WeekRecord | null> {
  const [week] = await tx
    .select()
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, siteId),
        eq(scheduleWeeks.weekStart, weekStart),
      ),
    )
    .for('update');
  return week ?? null;
}

export async function findWeek(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<WeekRecord | null> {
  const [week] = await executor
    .select()
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, siteId),
        eq(scheduleWeeks.weekStart, weekStart),
      ),
    );
  return week ?? null;
}

/** Any change to a week: a new version, and "changed since publish" once it was published. */
export async function markChanged(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<void> {
  await tx
    .update(scheduleWeeks)
    .set({
      version: sql`${scheduleWeeks.version} + 1`,
      changedSincePublish: sql`${scheduleWeeks.changedSincePublish} or ${scheduleWeeks.status} = 'published'`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, siteId),
        eq(scheduleWeeks.weekStart, weekStart),
      ),
    );
}

/** A change that was sent as it was made (an approved request): a new version, nothing left to send. */
export async function bumpWeek(
  tx: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<void> {
  await tx
    .update(scheduleWeeks)
    .set({ version: sql`${scheduleWeeks.version} + 1`, updatedAt: new Date() })
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, siteId),
        eq(scheduleWeeks.weekStart, weekStart),
      ),
    );
}

/** Weekly scheduled minutes that warn: the site's weekly overtime line in force on the week's first day. */
export async function weeklyLimit(
  executor: Executor,
  orgId: string,
  siteId: string,
  weekStart: string,
): Promise<number> {
  const [rule] = await executor
    .select({ minutes: siteRules.otWeeklyMinutes })
    .from(siteRules)
    .where(
      and(eq(siteRules.orgId, orgId), eq(siteRules.siteId, siteId), lte(siteRules.effectiveFrom, weekStart)),
    )
    .orderBy(desc(siteRules.effectiveFrom))
    .limit(1);
  return rule?.minutes ?? DEFAULT_WEEKLY_LIMIT_MINUTES;
}

export interface PersonShiftRow {
  readonly assignmentId: string;
  readonly personId: string;
  readonly shiftId: string;
  readonly siteId: string;
  readonly workDate: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly unpaidBreakMinutes: number;
}

/** Live assignments on active shifts for these people with a work date in [from, to). Any site. */
export async function personShifts(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<PersonShiftRow[]> {
  if (personIds.length === 0) return [];
  return executor
    .select({
      assignmentId: shiftAssignments.id,
      personId: shiftAssignments.personId,
      shiftId: shifts.id,
      siteId: shifts.siteId,
      workDate: shifts.workDate,
      startAt: shifts.startAt,
      endAt: shifts.endAt,
      unpaidBreakMinutes: shifts.unpaidBreakMinutes,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, and(eq(shifts.orgId, shiftAssignments.orgId), eq(shifts.id, shiftAssignments.shiftId)))
    .where(
      and(
        eq(shiftAssignments.orgId, orgId),
        inArray(shiftAssignments.personId, [...personIds]),
        isNull(shiftAssignments.deletedAt),
        isNull(shifts.deletedAt),
        eq(shifts.status, 'active'),
        gte(shifts.workDate, from),
        lt(shifts.workDate, to),
      ),
    )
    .orderBy(asc(shifts.startAt));
}

/** The same, as it was sent to them (what a worker may know). */
export async function publishedPersonShifts(
  executor: Executor,
  orgId: string,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<PersonShiftRow[]> {
  if (personIds.length === 0) return [];
  return executor
    .select({
      assignmentId: publishedAssignments.id,
      personId: publishedAssignments.personId,
      shiftId: publishedShifts.shiftId,
      siteId: publishedShifts.siteId,
      workDate: publishedShifts.workDate,
      startAt: publishedShifts.startAt,
      endAt: publishedShifts.endAt,
      unpaidBreakMinutes: publishedShifts.unpaidBreakMinutes,
    })
    .from(publishedAssignments)
    .innerJoin(
      publishedShifts,
      and(
        eq(publishedShifts.orgId, publishedAssignments.orgId),
        eq(publishedShifts.shiftId, publishedAssignments.shiftId),
      ),
    )
    .where(
      and(
        eq(publishedAssignments.orgId, orgId),
        inArray(publishedAssignments.personId, [...personIds]),
        eq(publishedShifts.status, 'active'),
        gte(publishedShifts.workDate, from),
        lt(publishedShifts.workDate, to),
      ),
    )
    .orderBy(asc(publishedShifts.startAt));
}

export interface PersonFactsRow {
  readonly id: string;
  readonly status: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** The target of a warning check: a shift (real or about to be made) in a site week. */
export interface WarningTarget {
  readonly shiftId: string;
  readonly siteId: string;
  readonly weekStart: string;
  readonly workDate: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly unpaidBreakMinutes: number;
}

/**
 * Certification and skill warnings for a person on a shift (SPEC 4.10): what the shift's area, template
 * and the shift itself require, against the person's cards and skill levels. Every caller stores the
 * result and asks for a typed reason when it is not empty.
 */
export async function clearanceWarnings(
  executor: Executor,
  orgId: string,
  personId: string,
  target: WarningTarget,
): Promise<ScheduleWarning[]> {
  const found = await clearanceFor(executor, orgId, [{ personId, shiftId: target.shiftId }]);
  return found.get(clearanceKey(personId, target.shiftId)) ?? [];
}

/** Approved time off on the shift date (SPEC 4.8): putting the person on the shift anyway needs a typed reason. */
export async function timeOffWarnings(
  executor: Executor,
  orgId: string,
  personId: string,
  target: WarningTarget,
): Promise<ScheduleWarning[]> {
  const rows = await approvedTimeOffBetween(executor, orgId, target.workDate, target.workDate, [personId]);
  if (rows.length === 0) return [];
  return [
    { kind: 'time_off', text: `Approved time off that day (${rows.map((row) => row.typeName).join(', ')}).` },
  ];
}

const toPersonShift = (
  row: Pick<PersonShiftRow, 'shiftId' | 'workDate' | 'startAt' | 'endAt' | 'unpaidBreakMinutes'>,
  weekStart: string,
): PersonShift => ({
  shiftId: row.shiftId,
  workDate: row.workDate,
  startAt: row.startAt,
  endAt: row.endAt,
  unpaidBreakMinutes: row.unpaidBreakMinutes,
  inWeek: row.workDate >= weekStart && row.workDate < addDays(weekStart, 7),
});

/** Every warning for one person on one shift. `ignoreShiftIds` leaves out shifts they are about to leave (a swap); `asSent` counts only shifts the person was sent. */
export async function warningsFor(
  executor: Executor,
  orgId: string,
  person: PersonFactsRow,
  target: WarningTarget,
  options: {
    readonly ignoreShiftIds?: readonly string[];
    readonly limit?: number;
    readonly asSent?: boolean;
  } = {},
): Promise<ScheduleWarning[]> {
  const around = await (options.asSent ? publishedPersonShifts : personShifts)(
    executor,
    orgId,
    [person.id],
    addDays(target.weekStart, -1),
    addDays(target.weekStart, 8),
  );
  const ignore = new Set([target.shiftId, ...(options.ignoreShiftIds ?? [])]);
  // One after another: the executor is often a transaction, and one connection runs one query at a time.
  const limit =
    options.limit !== undefined
      ? options.limit
      : await weeklyLimit(executor, orgId, target.siteId, target.weekStart);
  const clearance = await clearanceWarnings(executor, orgId, person.id, target);
  const timeOff = await timeOffWarnings(executor, orgId, person.id, target);
  const availability = await availabilityWarnings(executor, orgId, person.id, target);
  return assignmentWarnings({
    target: toPersonShift(target, target.weekStart),
    others: around
      .filter((row) => !ignore.has(row.shiftId))
      .map((row) => toPersonShift(row, target.weekStart)),
    person,
    weeklyLimitMinutes: limit,
    clearance,
    timeOff,
    availability,
  });
}

/** Live warnings for every assignment in a week grid, in a few queries. */
export async function warningsForWeek(
  executor: Executor,
  orgId: string,
  input: {
    readonly siteId: string;
    readonly weekStart: string;
    readonly assignments: readonly {
      readonly id: string;
      readonly shiftId: string;
      readonly personId: string;
    }[];
    readonly shifts: readonly RawShift[];
    readonly people: readonly PersonFactsRow[];
  },
): Promise<Map<string, ScheduleWarning[]>> {
  const out = new Map<string, ScheduleWarning[]>();
  if (input.assignments.length === 0) return out;
  const personIds = [...new Set(input.assignments.map((row) => row.personId))];
  const around = await personShifts(
    executor,
    orgId,
    personIds,
    addDays(input.weekStart, -1),
    addDays(input.weekStart, 8),
  );
  const limit = await weeklyLimit(executor, orgId, input.siteId, input.weekStart);
  const cleared = await clearanceFor(
    executor,
    orgId,
    input.assignments.map((row) => ({ personId: row.personId, shiftId: row.shiftId })),
  );
  const patterns = await loadAvailability(executor, orgId, personIds);
  const timezone = patterns.size > 0 ? await siteZone(executor, orgId, input.siteId) : 'UTC';
  const byPerson = new Map<string, PersonShiftRow[]>();
  for (const row of around) byPerson.set(row.personId, [...(byPerson.get(row.personId) ?? []), row]);
  const shiftBy = new Map(input.shifts.map((shift) => [shift.id, shift]));
  const personBy = new Map(input.people.map((person) => [person.id, person]));
  for (const assignment of input.assignments) {
    const shift = shiftBy.get(assignment.shiftId);
    const person = personBy.get(assignment.personId);
    if (!shift || !person || shift.status !== 'active') {
      out.set(assignment.id, []);
      continue;
    }
    const target: WarningTarget = {
      shiftId: shift.id,
      siteId: shift.siteId,
      weekStart: input.weekStart,
      workDate: shift.workDate,
      startAt: shift.startAt,
      endAt: shift.endAt,
      unpaidBreakMinutes: shift.unpaidBreakMinutes,
    };
    const clearance = cleared.get(clearanceKey(person.id, shift.id)) ?? [];
    const timeOff = await timeOffWarnings(executor, orgId, person.id, target);
    out.set(
      assignment.id,
      assignmentWarnings({
        target: toPersonShift(target, input.weekStart),
        others: (byPerson.get(person.id) ?? [])
          .filter((row) => row.shiftId !== shift.id)
          .map((row) => toPersonShift(row, input.weekStart)),
        person,
        weeklyLimitMinutes: limit,
        clearance,
        timeOff,
        availability: availabilityWarning(patterns.get(person.id), target, timezone),
      }),
    );
  }
  return out;
}

/** Shifts with their area and template names, as the DTO builder reads them. */
export async function loadRawShifts(
  executor: Executor,
  orgId: string,
  where: { readonly siteId?: string; readonly weekStart?: string; readonly ids?: readonly string[] },
): Promise<RawShift[]> {
  const found = await executor
    .select({
      shift: shifts,
      areaName: areas.name,
      templateCode: shiftTemplates.code,
      templateName: shiftTemplates.name,
      color: shiftTemplates.color,
    })
    .from(shifts)
    .leftJoin(areas, and(eq(areas.orgId, shifts.orgId), eq(areas.id, shifts.areaId)))
    .leftJoin(
      shiftTemplates,
      and(eq(shiftTemplates.orgId, shifts.orgId), eq(shiftTemplates.id, shifts.templateId)),
    )
    .where(
      and(
        eq(shifts.orgId, orgId),
        isNull(shifts.deletedAt),
        where.siteId ? eq(shifts.siteId, where.siteId) : undefined,
        where.weekStart ? eq(shifts.weekStart, where.weekStart) : undefined,
        where.ids ? (where.ids.length > 0 ? inArray(shifts.id, [...where.ids]) : sql`false`) : undefined,
      ),
    )
    .orderBy(asc(shifts.workDate), asc(shifts.startAt), asc(shiftTemplates.code));
  return found.map(({ shift, areaName, templateCode, templateName, color }) => ({
    id: shift.id,
    version: shift.version,
    siteId: shift.siteId,
    workDate: shift.workDate,
    startAt: shift.startAt,
    endAt: shift.endAt,
    unpaidBreakMinutes: shift.unpaidBreakMinutes,
    headcount: shift.headcount,
    areaId: shift.areaId,
    areaName,
    templateId: shift.templateId,
    templateCode,
    templateName,
    color,
    status: shift.status,
    note: shift.note,
    leadPersonId: shift.leadPersonId,
  }));
}

/** Locks the week row, then the shift: every writer takes them in that order, so two editors never deadlock. */
export async function lockShift(tx: Executor, orgId: string, shiftId: string): Promise<ShiftRecord> {
  if (!isUuid(shiftId)) throw notFound('That shift');
  const [where] = await tx
    .select({ siteId: shifts.siteId, weekStart: shifts.weekStart })
    .from(shifts)
    .where(and(eq(shifts.orgId, orgId), eq(shifts.id, shiftId), isNull(shifts.deletedAt)));
  if (!where) throw notFound('That shift');
  await lockWeek(tx, orgId, where.siteId, where.weekStart);
  const [shift] = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.orgId, orgId), eq(shifts.id, shiftId), isNull(shifts.deletedAt)))
    .for('update');
  if (!shift) throw notFound('That shift');
  return shift;
}

/** Locks several shifts in one fixed order: every week first, then every shift. Missing shifts are left out. */
export async function lockShifts(
  tx: Executor,
  orgId: string,
  shiftIds: readonly string[],
): Promise<Map<string, ShiftRecord>> {
  const ids = [...new Set(shiftIds)].filter(isUuid);
  if (ids.length === 0) return new Map();
  const where = await tx
    .select({ siteId: shifts.siteId, weekStart: shifts.weekStart })
    .from(shifts)
    .where(and(eq(shifts.orgId, orgId), inArray(shifts.id, ids), isNull(shifts.deletedAt)));
  const weeks = [...new Set(where.map((row) => `${row.siteId}|${row.weekStart}`))].sort();
  for (const week of weeks) {
    const [siteId, weekStart] = week.split('|') as [string, string];
    await lockWeek(tx, orgId, siteId, weekStart);
  }
  const found = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.orgId, orgId), inArray(shifts.id, ids), isNull(shifts.deletedAt)))
    .orderBy(asc(shifts.id))
    .for('update');
  return new Map(found.map((shift) => [shift.id, shift]));
}

export async function liveAssignmentCount(
  executor: Executor,
  orgId: string,
  shiftId: string,
): Promise<number> {
  const [found] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(shiftAssignments)
    .where(
      and(
        eq(shiftAssignments.orgId, orgId),
        eq(shiftAssignments.shiftId, shiftId),
        isNull(shiftAssignments.deletedAt),
      ),
    );
  return found?.n ?? 0;
}

export interface InsertAssignmentOptions {
  readonly overrideReason?: string | null;
  /** Raise the headcount when the shift is full (bulk fill and copy), instead of refusing. */
  readonly growHeadcount?: boolean;
  readonly isSample?: boolean;
  /** Shifts the person is about to leave, left out of the overlap and hours check (a swap). */
  readonly ignoreShiftIds?: readonly string[];
  readonly weeklyLimit?: number;
}

export interface InsertedAssignment {
  readonly id: string;
  readonly warnings: ScheduleWarning[];
}

/** The reason a not cleared assignment needs (SPEC 4.10 choice: warn, then a typed reason). */
export function reasonNeeded(warnings: readonly ScheduleWarning[]): Error {
  return invalid(
    `${warnings
      .filter((warning) => needsReason([warning]))
      .map((warning) => warning.text)
      .join(' ')} Type why you are putting them on anyway.`.trim(),
    { overrideReason: 'Type a reason of at least 3 letters.' },
  );
}

/**
 * Puts one person on one shift (the shift row is locked by the caller). Refuses an ended or removed
 * person, a person already on the shift and a full shift (unless `growHeadcount`). Stores the
 * warnings as they were, and needs a typed reason for a not cleared person.
 */
export async function insertAssignment(
  tx: Executor,
  ctx: DomainContext,
  shift: ShiftRecord,
  personId: string,
  options: InsertAssignmentOptions = {},
): Promise<InsertedAssignment> {
  if (shift.status !== 'active') throw conflict('This shift was cancelled.');
  if (!isUuid(personId)) throw notFound('That person');
  const [person] = await tx
    .select({ id: people.id, status: people.status, startDate: people.startDate, endDate: people.endDate })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId), isNull(people.deletedAt)))
    .for('share');
  if (!person) throw notFound('That person');
  if (person.status === 'ended') throw invalid('This person has ended. Pick someone who still works here.');
  const [already] = await tx
    .select({ id: shiftAssignments.id })
    .from(shiftAssignments)
    .where(
      and(
        eq(shiftAssignments.orgId, ctx.orgId),
        eq(shiftAssignments.shiftId, shift.id),
        eq(shiftAssignments.personId, personId),
        isNull(shiftAssignments.deletedAt),
      ),
    );
  if (already) throw conflict('This person is already on this shift.');
  const taken = await liveAssignmentCount(tx, ctx.orgId, shift.id);
  if (taken >= shift.headcount) {
    if (!options.growHeadcount) throw conflict('This shift is full. Add a slot first.');
    if (taken >= 200) throw conflict('A shift can hold at most 200 people.');
    await tx
      .update(shifts)
      .set({ headcount: taken + 1, version: sql`${shifts.version} + 1`, updatedAt: new Date() })
      .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, shift.id)));
  }
  const warnings = await warningsFor(
    tx,
    ctx.orgId,
    person,
    {
      shiftId: shift.id,
      siteId: shift.siteId,
      weekStart: shift.weekStart,
      workDate: shift.workDate,
      startAt: shift.startAt,
      endAt: shift.endAt,
      unpaidBreakMinutes: shift.unpaidBreakMinutes,
    },
    { ignoreShiftIds: options.ignoreShiftIds, limit: options.weeklyLimit },
  );
  const reason = options.overrideReason?.trim() || null;
  if (needsReason(warnings) && !isReason(reason)) throw reasonNeeded(warnings);
  if (reason !== null && !isReason(reason))
    throw invalid('A reason needs at least 3 letters.', {
      overrideReason: 'Type a reason of at least 3 letters.',
    });
  const [made] = await tx
    .insert(shiftAssignments)
    .values({
      orgId: ctx.orgId,
      shiftId: shift.id,
      personId,
      assignedBy: ctx.actorKind === 'user' ? ctx.userId : null,
      overrideReason: reason,
      warnings,
      isSample: options.isSample ?? false,
    })
    .returning({ id: shiftAssignments.id });
  return { id: made!.id, warnings };
}
