/**
 * The week grid (docs/crew/SPEC.md 5.3 and 6.1 `/schedule`): read one site week as the reader may
 * see it, add shifts from templates, one off shifts, edits with `version`, people on and off shifts
 * (one at a time or a crew for a whole week), copy last week and clear the draft. Reading needs
 * `schedule:read`; writing needs `schedule:draft` inside the supervisor's sites. Every write runs in
 * one transaction with an activity row and marks the week changed (SPEC "changed since publish").
 * Publishing lives in `publish.ts`, shift requests in `shift-requests.ts`.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewAtSite } from '@kitstak/crew-bridge';
import { approvedTimeOffBetween } from './time-off-days';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  people,
  scheduleWeeks,
  shiftAssignments,
  shiftRequests,
  shiftTemplates,
  shifts,
  sites,
} from '@/server/db/schema';
import { conflict, invalid, isDomainError, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import { isReason, MAX_SHIFT_MINUTES, shiftTimes, spanMinutes, templateDates } from '@/lib/schedule';
import { wallClock, weekDates, weekStartOf } from '@/lib/time/zone';
import { requireCrew, type CrewAccess } from './access';
import { assertVersion, cleanText, inTx, isUuid, todayInZone, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { siteInScope } from './people';
import {
  ensureWeek,
  findWeek,
  insertAssignment,
  liveAssignmentCount,
  loadRawShifts,
  loadSite,
  lockShift,
  lockWeek,
  markChanged,
  requireSiteScope,
  warningsForWeek,
  weeklyLimit,
  type ShiftRecord,
  type SiteRecord,
} from './schedule-core';
import { loadPublishedWeek } from './published';
import {
  scheduleSight,
  toWeekBody,
  type RawPerson,
  type ScheduleWeekBody,
  type WeekState,
} from './schedule-dto';
import { listTemplates, type TemplateRow } from './templates';

/* Reading --------------------------------------------------------------------------------------- */

export interface SiteOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string;
  readonly weekStart: number;
}

/** Sites whose schedule the reader may open: every live site, narrowed to a supervisor's or lead's sites. */
export async function scheduleSites(
  executor: Executor,
  orgId: string,
  access: CrewAccess,
): Promise<SiteRecord[]> {
  const found = await executor
    .select()
    .from(sites)
    .where(and(eq(sites.orgId, orgId), isNull(sites.deletedAt), isNull(sites.archivedAt)))
    .orderBy(sql`${sites.isDefault} desc`, asc(sites.name));
  return found.filter((site) => (access.siteIds ? access.siteIds.includes(site.id) : true));
}

export interface ScheduleWeekDto extends ScheduleWeekBody {
  readonly site: SiteOption;
  readonly sites: readonly SiteOption[];
  readonly weekStart: string;
  readonly today: string;
  readonly dates: readonly string[];
  readonly state: {
    readonly exists: boolean;
    readonly status: 'draft' | 'published';
    readonly version: number;
    readonly publishCount: number;
    readonly publishedAt: string | null;
    readonly changedSincePublish: boolean;
  };
  readonly templates: readonly TemplateRow[];
  readonly areas: readonly { readonly id: string; readonly code: string; readonly name: string }[];
  /** Pickups, drops and agreed swaps waiting at this site, for readers who decide them. */
  readonly pendingRequests: number;
  readonly canPublish: boolean;
  /** Approved time off per person and date (SPEC 4.8): the type for supervisors and up, "Out" for a lead or a viewer. */
  readonly out: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const toOption = (site: SiteRecord): SiteOption => ({
  id: site.id,
  code: site.code,
  name: site.name,
  timezone: site.timezone,
  weekStart: site.weekStart,
});

/** People shown as rows: current people whose home site is here, and anyone on a shift here this week. */
async function gridPeople(
  executor: Executor,
  orgId: string,
  siteId: string,
  assignedIds: readonly string[],
): Promise<(RawPerson & { startDate: string | null; endDate: string | null })[]> {
  const found = await executor
    .select({ person: people, areaName: areas.name })
    .from(people)
    .leftJoin(areas, and(eq(areas.orgId, people.orgId), eq(areas.id, people.usualAreaId)))
    .where(
      and(
        eq(people.orgId, orgId),
        isNull(people.deletedAt),
        or(
          and(eq(people.homeSiteId, siteId), ne(people.status, 'ended')),
          assignedIds.length > 0 ? inArray(people.id, [...assignedIds]) : sql`false`,
        ),
      ),
    )
    .orderBy(asc(people.lastName), asc(people.firstName));
  return found.map(({ person, areaName }) => ({
    id: person.id,
    number: person.number,
    firstName: person.firstName,
    lastName: person.lastName,
    preferredName: person.preferredName,
    kind: person.kind,
    status: person.status,
    homeSiteId: person.homeSiteId,
    usualAreaId: person.homeSiteId === siteId ? person.usualAreaId : null,
    usualAreaName: person.homeSiteId === siteId ? areaName : null,
    leadPersonId: person.leadPersonId,
    startDate: person.startDate,
    endDate: person.endDate,
  }));
}

/** One site week, as the reader may see it (SPEC 3.2 sight rules in `schedule-dto.ts`). */
export const getScheduleWeek = scoped(async function getScheduleWeek(
  ctx: DomainContext,
  input: { readonly siteId?: string | null; readonly week?: string | null } = {},
): Promise<ScheduleWeekDto> {
  const reader = await requireCrew(ctx, 'schedule:read');
  const visibleSites = await scheduleSites(db, ctx.orgId, reader);
  if (visibleSites.length === 0) throw notFound('A site');
  const site = visibleSites.find((entry) => entry.id === input.siteId) ?? visibleSites[0]!;
  const access = crewAtSite(reader, site.id);
  const today = todayInZone(site.timezone);
  const weekStart = weekStartOf(input.week && isRealDate(input.week) ? input.week : today, site.weekStart);
  const dates = weekDates(weekStart);
  const draft = crewAllows(ctx, access, 'schedule:draft');
  const sight = scheduleSight(access, siteInScope(access, site.id), { draft });
  const week = await findWeek(db, ctx.orgId, site.id, weekStart);
  const state: WeekState = week
    ? {
        exists: true,
        status: week.status === 'published' ? 'published' : 'draft',
        version: week.version,
        publishCount: week.publishCount,
        publishedAt: week.publishedAt,
        changedSincePublish: sight.seeDraft && week.changedSincePublish,
      }
    : {
        exists: false,
        status: 'draft',
        version: 0,
        publishCount: 0,
        publishedAt: null,
        changedSincePublish: false,
      };
  const visible = state.status === 'published' || sight.seeDraft;
  // Builders see the working week; everyone else reads the copy that was last sent.
  const sent = visible && !sight.seeDraft ? await loadPublishedWeek(db, ctx.orgId, site.id, weekStart) : null;
  const rawShifts = sent
    ? sent.shifts
    : visible
      ? await loadRawShifts(db, ctx.orgId, { siteId: site.id, weekStart })
      : [];
  const assignments = sent
    ? sent.assignments
    : rawShifts.length
      ? await db
          .select({
            id: shiftAssignments.id,
            shiftId: shiftAssignments.shiftId,
            personId: shiftAssignments.personId,
            overrideReason: shiftAssignments.overrideReason,
          })
          .from(shiftAssignments)
          .where(
            and(
              eq(shiftAssignments.orgId, ctx.orgId),
              inArray(
                shiftAssignments.shiftId,
                rawShifts.map((shift) => shift.id),
              ),
              isNull(shiftAssignments.deletedAt),
            ),
          )
          .orderBy(asc(shiftAssignments.createdAt))
      : [];
  const rows = visible
    ? await gridPeople(db, ctx.orgId, site.id, [...new Set(assignments.map((row) => row.personId))])
    : [];
  const warnings = sight.canDraft
    ? await warningsForWeek(db, ctx.orgId, {
        siteId: site.id,
        weekStart,
        assignments,
        shifts: rawShifts,
        people: rows,
      })
    : new Map();
  const body = toWeekBody(
    { timezone: site.timezone, dates, state, shifts: rawShifts, assignments, people: rows, warnings },
    sight,
  );
  const [templates, areaRows, pending] = await Promise.all([
    sight.canDraft ? listTemplates(ctx, { siteId: site.id }) : Promise.resolve([] as TemplateRow[]),
    db
      .select({ id: areas.id, code: areas.code, name: areas.name })
      .from(areas)
      .where(and(eq(areas.orgId, ctx.orgId), eq(areas.siteId, site.id), isNull(areas.deletedAt)))
      .orderBy(asc(areas.position), asc(areas.name)),
    crewAllows(ctx, access, 'request:decide') && sight.canDraft
      ? db
          .select({ n: sql<number>`count(*)::int` })
          .from(shiftRequests)
          .innerJoin(shifts, and(eq(shifts.orgId, shiftRequests.orgId), eq(shifts.id, shiftRequests.shiftId)))
          .where(
            and(
              eq(shiftRequests.orgId, ctx.orgId),
              eq(shiftRequests.status, 'pending'),
              or(ne(shiftRequests.kind, 'swap'), eq(shiftRequests.peerAnswer, 'agreed')),
              eq(shifts.siteId, site.id),
              sql`${shifts.startAt} > now()`,
            ),
          )
      : Promise.resolve([{ n: 0 }]),
  ]);
  const outRows =
    body.people.length > 0
      ? await approvedTimeOffBetween(
          db,
          ctx.orgId,
          dates[0]!,
          dates.at(-1)!,
          body.people.map((person) => person.id),
        )
      : [];
  const showType = crewAllows(ctx, access, 'timeoff:decide');
  const out: Record<string, Record<string, string>> = {};
  for (const row of outRows) {
    for (const date of dates) {
      if (date < row.startDate || date > row.endDate) continue;
      out[row.personId] = { ...(out[row.personId] ?? {}), [date]: showType ? row.typeName : 'Out' };
    }
  }
  return {
    ...body,
    out,
    site: toOption(site),
    sites: visibleSites.map(toOption),
    weekStart,
    today,
    dates,
    state: { ...state, publishedAt: state.publishedAt ? state.publishedAt.toISOString() : null },
    templates,
    areas: areaRows,
    pendingRequests: pending[0]?.n ?? 0,
    canPublish: sight.canDraft && crewAllows(ctx, access, 'schedule:publish'),
  };
});

/* Writing shifts -------------------------------------------------------------------------------- */

async function draftAccess(ctx: DomainContext, siteId: string): Promise<CrewAccess> {
  const access = await requireCrew(ctx, 'schedule:draft');
  requireSiteScope(access, siteId);
  return access;
}

const actor = (ctx: DomainContext) => (ctx.actorKind === 'user' ? ctx.userId : null);

interface TemplateRecord {
  readonly id: string;
  readonly siteId: string;
  readonly areaId: string | null;
  readonly startTime: string;
  readonly endTime: string;
  readonly unpaidBreakMinutes: number;
  readonly weekdays: readonly number[];
  readonly defaultHeadcount: number;
}

async function insertShift(
  tx: Executor,
  ctx: DomainContext,
  site: SiteRecord,
  input: {
    readonly workDate: string;
    readonly startTime: string;
    readonly endTime: string;
    readonly unpaidBreakMinutes: number;
    readonly headcount: number;
    readonly areaId: string | null;
    readonly templateId: string | null;
    readonly note?: string | null;
    readonly isSample?: boolean;
  },
): Promise<ShiftRecord> {
  const weekStart = weekStartOf(input.workDate, site.weekStart);
  await ensureWeek(tx, ctx.orgId, site.id, weekStart, input.isSample ?? false);
  const times = shiftTimes(input.workDate, input.startTime, input.endTime, site.timezone);
  const span = spanMinutes(times.startAt, times.endAt);
  if (span <= 0 || span > MAX_SHIFT_MINUTES)
    throw invalid('A shift can be at most 24 hours.', { endTime: 'Pick an earlier end.' });
  if (input.unpaidBreakMinutes >= span)
    throw invalid('The break is longer than the shift.', { unpaidBreakMinutes: 'Use a shorter break.' });
  const [made] = await tx
    .insert(shifts)
    .values({
      orgId: ctx.orgId,
      siteId: site.id,
      weekStart,
      areaId: input.areaId,
      templateId: input.templateId,
      workDate: input.workDate,
      startAt: times.startAt,
      endAt: times.endAt,
      unpaidBreakMinutes: input.unpaidBreakMinutes,
      headcount: input.headcount,
      note: cleanText(input.note),
      isSample: input.isSample ?? false,
      createdBy: actor(ctx),
      updatedBy: actor(ctx),
    })
    .returning();
  await markChanged(tx, ctx.orgId, site.id, weekStart);
  return made!;
}

async function loadTemplates(
  executor: Executor,
  orgId: string,
  siteId: string,
  ids?: readonly string[] | null,
): Promise<TemplateRecord[]> {
  return executor
    .select({
      id: shiftTemplates.id,
      siteId: shiftTemplates.siteId,
      areaId: shiftTemplates.areaId,
      startTime: shiftTemplates.startTime,
      endTime: shiftTemplates.endTime,
      unpaidBreakMinutes: shiftTemplates.unpaidBreakMinutes,
      weekdays: shiftTemplates.weekdays,
      defaultHeadcount: shiftTemplates.defaultHeadcount,
    })
    .from(shiftTemplates)
    .where(
      and(
        eq(shiftTemplates.orgId, orgId),
        eq(shiftTemplates.siteId, siteId),
        isNull(shiftTemplates.deletedAt),
        ids ? (ids.length > 0 ? inArray(shiftTemplates.id, [...ids]) : sql`false`) : undefined,
      ),
    )
    .orderBy(asc(shiftTemplates.startTime));
}

/** A day outside the week would be left out without a word. */
function requireDaysInWeek(weekStart: string, dates: readonly string[] | null | undefined): void {
  const days = new Set(weekDates(weekStart));
  if (dates?.some((date) => !days.has(date)))
    throw invalid('Pick days in that week.', {
      dates: `The week is ${weekStart} to ${addDays(weekStart, 6)}.`,
    });
}

export interface AddFromTemplatesInput {
  readonly siteId: string;
  readonly weekStart: string;
  /** Leave out for every template of the site. */
  readonly templateIds?: readonly string[] | null;
  /** Leave out for every template day in the week. */
  readonly dates?: readonly string[] | null;
}

/**
 * Builds the week from templates: one shift per template and template day, with the template's
 * headcount. A template that already has its shift on a day is skipped, so running it twice is safe.
 */
export const addShiftsFromTemplates = scoped(async function addShiftsFromTemplates(
  ctx: DomainContext,
  input: AddFromTemplatesInput,
  options: { readonly isSample?: boolean } = {},
  existing?: Executor,
): Promise<{ readonly added: number; readonly skipped: number }> {
  await draftAccess(ctx, input.siteId);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    if (!isRealDate(input.weekStart)) throw invalid('Pick a week.');
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const templates = await loadTemplates(tx, ctx.orgId, site.id, input.templateIds);
    if (templates.length === 0) throw invalid('Add a shift template first.');
    requireDaysInWeek(weekStart, input.dates);
    const wanted = input.dates ? new Set(input.dates) : null;
    // Locks the week first: two clicks at once still make each shift once.
    await ensureWeek(tx, ctx.orgId, site.id, weekStart, options.isSample ?? false);
    const existingRows = await tx
      .select({ templateId: shifts.templateId, workDate: shifts.workDate })
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, site.id),
          eq(shifts.weekStart, weekStart),
          isNull(shifts.deletedAt),
        ),
      );
    const have = new Set(existingRows.map((row) => `${row.templateId}|${row.workDate}`));
    let added = 0;
    let skipped = 0;
    for (const template of templates) {
      for (const workDate of templateDates(weekStart, template.weekdays)) {
        if (wanted && !wanted.has(workDate)) continue;
        if (have.has(`${template.id}|${workDate}`)) {
          skipped += 1;
          continue;
        }
        await insertShift(tx, ctx, site, {
          workDate,
          startTime: template.startTime,
          endTime: template.endTime,
          unpaidBreakMinutes: template.unpaidBreakMinutes,
          headcount: template.defaultHeadcount,
          areaId: template.areaId,
          templateId: template.id,
          isSample: options.isSample,
        });
        added += 1;
      }
    }
    if (!options.isSample)
      await logActivity(tx, ctx, {
        verb: 'schedule.templates_added',
        entityType: 'schedule_week',
        after: { siteId: site.id, weekStart, added, skipped },
      });
    return { added, skipped };
  }, existing);
});

export interface ShiftInput {
  readonly siteId: string;
  readonly workDate: string;
  readonly templateId?: string | null;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly unpaidBreakMinutes?: number | null;
  readonly headcount?: number | null;
  readonly areaId?: string | null;
  readonly note?: string | null;
}

async function checkArea(
  executor: Executor,
  orgId: string,
  siteId: string,
  areaId: string | null,
): Promise<void> {
  if (!areaId) return;
  const [area] = await executor
    .select({ siteId: areas.siteId })
    .from(areas)
    .where(and(eq(areas.orgId, orgId), eq(areas.id, areaId), isNull(areas.deletedAt)));
  if (!area || area.siteId !== siteId)
    throw invalid('Pick an area at this site.', { areaId: 'That area is not at this site.' });
}

/** One shift on one date, from a template or typed times. */
export const createShift = scoped(async function createShift(
  ctx: DomainContext,
  input: ShiftInput,
): Promise<{ readonly id: string }> {
  await draftAccess(ctx, input.siteId);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    if (!isRealDate(input.workDate))
      throw invalid('Pick a date.', { workDate: 'Use a date like 2026-12-01.' });
    const template = input.templateId
      ? (await loadTemplates(tx, ctx.orgId, site.id, [input.templateId]))[0]
      : undefined;
    if (input.templateId && !template)
      throw invalid('Pick a template at this site.', { templateId: 'That template is not at this site.' });
    const startTime = input.startTime ?? template?.startTime;
    const endTime = input.endTime ?? template?.endTime;
    if (!startTime || !endTime)
      throw invalid('A shift needs a start and an end.', { startTime: 'Use a time like 06:00.' });
    const areaId = input.areaId !== undefined ? cleanText(input.areaId) : (template?.areaId ?? null);
    await checkArea(tx, ctx.orgId, site.id, areaId);
    const headcount = input.headcount ?? template?.defaultHeadcount ?? 1;
    if (headcount < 1 || headcount > 200)
      throw invalid('Use 1 to 200 people.', { headcount: 'Use 1 to 200 people.' });
    const shift = await insertShift(tx, ctx, site, {
      workDate: input.workDate,
      startTime,
      endTime,
      unpaidBreakMinutes: input.unpaidBreakMinutes ?? template?.unpaidBreakMinutes ?? 30,
      headcount,
      areaId,
      templateId: template?.id ?? null,
      note: input.note,
    });
    await logActivity(tx, ctx, {
      verb: 'shift.created',
      entityType: 'shift',
      entityId: shift.id,
      after: {
        workDate: shift.workDate,
        startAt: shift.startAt.toISOString(),
        endAt: shift.endAt.toISOString(),
        headcount,
      },
    });
    return { id: shift.id };
  });
});

export interface ShiftPatch {
  readonly startTime?: string;
  readonly endTime?: string;
  readonly unpaidBreakMinutes?: number;
  readonly headcount?: number;
  readonly areaId?: string | null;
  readonly note?: string | null;
  readonly leadPersonId?: string | null;
}

/** Edits one shift with the version the editor read (409 with a plain message when stale). */
export const updateShift = scoped(async function updateShift(
  ctx: DomainContext,
  shiftId: string,
  version: number,
  patch: ShiftPatch,
): Promise<{ readonly id: string; readonly version: number }> {
  const access = await requireCrew(ctx, 'schedule:draft');
  return inTx(async (tx) => {
    const shift = await lockShift(tx, ctx.orgId, shiftId);
    requireSiteScope(access, shift.siteId);
    assertVersion(shift.version, version);
    const site = await loadSite(tx, ctx.orgId, shift.siteId);
    const startTime = patch.startTime ?? clockOf(shift.startAt, site.timezone);
    const endTime = patch.endTime ?? clockOf(shift.endAt, site.timezone);
    const times = shiftTimes(shift.workDate, startTime, endTime, site.timezone);
    const span = spanMinutes(times.startAt, times.endAt);
    if (span > MAX_SHIFT_MINUTES)
      throw invalid('A shift can be at most 24 hours.', { endTime: 'Pick an earlier end.' });
    const unpaid = patch.unpaidBreakMinutes ?? shift.unpaidBreakMinutes;
    if (unpaid < 0 || unpaid >= span)
      throw invalid('The break is longer than the shift.', { unpaidBreakMinutes: 'Use a shorter break.' });
    const headcount = patch.headcount ?? shift.headcount;
    const taken = await liveAssignmentCount(tx, ctx.orgId, shift.id);
    if (headcount < Math.max(1, taken) || headcount > 200)
      throw invalid(
        `${taken} ${taken === 1 ? 'person is' : 'people are'} on this shift. Take people off before you lower the headcount.`,
        { headcount: `Use ${Math.max(1, taken)} to 200.` },
      );
    const areaId = patch.areaId !== undefined ? cleanText(patch.areaId) : shift.areaId;
    await checkArea(tx, ctx.orgId, site.id, areaId);
    const leadPersonId =
      patch.leadPersonId !== undefined ? cleanText(patch.leadPersonId) : shift.leadPersonId;
    if (leadPersonId && leadPersonId !== shift.leadPersonId) {
      const [lead] = await tx
        .select({ id: people.id })
        .from(people)
        .where(
          and(
            eq(people.orgId, ctx.orgId),
            eq(people.id, leadPersonId),
            isNull(people.deletedAt),
            ne(people.status, 'ended'),
          ),
        );
      if (!lead)
        throw invalid('Pick a lead who still works here.', { leadPersonId: 'That person is not here.' });
    }
    const [after] = await tx
      .update(shifts)
      .set({
        startAt: times.startAt,
        endAt: times.endAt,
        unpaidBreakMinutes: unpaid,
        headcount,
        areaId,
        leadPersonId,
        note: patch.note !== undefined ? cleanText(patch.note) : shift.note,
        version: sql`${shifts.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor(ctx),
      })
      .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, shift.id)))
      .returning({ version: shifts.version });
    await markChanged(tx, ctx.orgId, shift.siteId, shift.weekStart);
    await logActivity(tx, ctx, {
      verb: 'shift.changed',
      entityType: 'shift',
      entityId: shift.id,
      before: {
        startAt: shift.startAt.toISOString(),
        endAt: shift.endAt.toISOString(),
        headcount: shift.headcount,
        unpaidBreakMinutes: shift.unpaidBreakMinutes,
        areaId: shift.areaId,
        leadPersonId: shift.leadPersonId,
      },
      after: {
        startAt: times.startAt.toISOString(),
        endAt: times.endAt.toISOString(),
        headcount,
        unpaidBreakMinutes: unpaid,
        areaId,
        leadPersonId,
      },
    });
    return { id: shift.id, version: after!.version };
  });
});

function clockOf(instant: Date, timezone: string): string {
  const wall = wallClock(instant, timezone);
  return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`;
}

/** Removes a shift and takes everyone off it. Requests on it close when the change is sent (`published.ts`). */
export const removeShift = scoped(async function removeShift(
  ctx: DomainContext,
  shiftId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'schedule:draft');
  await inTx(async (tx) => {
    const shift = await lockShift(tx, ctx.orgId, shiftId);
    requireSiteScope(access, shift.siteId);
    const now = new Date();
    await tx
      .update(shiftAssignments)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(shiftAssignments.orgId, ctx.orgId),
          eq(shiftAssignments.shiftId, shift.id),
          isNull(shiftAssignments.deletedAt),
        ),
      );
    await tx
      .update(shifts)
      .set({ deletedAt: now, updatedAt: now, version: sql`${shifts.version} + 1` })
      .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, shift.id)));
    await markChanged(tx, ctx.orgId, shift.siteId, shift.weekStart);
    await logActivity(tx, ctx, {
      verb: 'shift.removed',
      entityType: 'shift',
      entityId: shift.id,
      before: { workDate: shift.workDate, startAt: shift.startAt.toISOString() },
    });
  });
});

/** A supervisor with sites puts only their own sites' people on shifts (the people they can see). */
async function requirePeopleInScope(
  executor: Executor,
  orgId: string,
  access: CrewAccess,
  personIds: readonly string[],
): Promise<void> {
  if (!access.siteIds) return;
  const ids = personIds.filter(isUuid);
  if (ids.length === 0) return;
  const found = await executor
    .select({ siteId: people.homeSiteId })
    .from(people)
    .where(and(eq(people.orgId, orgId), inArray(people.id, ids)));
  if (found.some((person) => !siteInScope(access, person.siteId))) throw notFound('That person');
}

/* People on shifts ------------------------------------------------------------------------------ */

export interface AssignInput {
  readonly shiftId: string;
  readonly personId: string;
  readonly overrideReason?: string | null;
}

/** Puts one person on one shift; answers the warnings it stored. */
export const assignPerson = scoped(async function assignPerson(
  ctx: DomainContext,
  input: AssignInput,
): Promise<{
  readonly id: string;
  readonly warnings: readonly { readonly kind: string; readonly text: string }[];
}> {
  const access = await requireCrew(ctx, 'schedule:draft');
  return inTx(async (tx) => {
    const shift = await lockShift(tx, ctx.orgId, input.shiftId);
    requireSiteScope(access, shift.siteId);
    await requirePeopleInScope(tx, ctx.orgId, access, [input.personId]);
    const made = await insertAssignment(tx, ctx, shift, input.personId, {
      overrideReason: input.overrideReason,
    });
    await markChanged(tx, ctx.orgId, shift.siteId, shift.weekStart);
    await logActivity(tx, ctx, {
      verb: 'shift.assigned',
      entityType: 'shift',
      entityId: shift.id,
      after: {
        personId: input.personId,
        warnings: made.warnings.map((warning) => warning.kind),
        overrideReason: input.overrideReason ?? null,
      },
    });
    return made;
  });
});

/** Takes a person off a shift (the slot opens again). Their requests on it close when the change is sent. */
export const unassignPerson = scoped(async function unassignPerson(
  ctx: DomainContext,
  assignmentId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'schedule:draft');
  if (!isUuid(assignmentId)) throw notFound('That assignment');
  await inTx(async (tx) => {
    const [row] = await tx
      .select({ assignment: shiftAssignments, shift: shifts })
      .from(shiftAssignments)
      .innerJoin(
        shifts,
        and(eq(shifts.orgId, shiftAssignments.orgId), eq(shifts.id, shiftAssignments.shiftId)),
      )
      .where(
        and(
          eq(shiftAssignments.orgId, ctx.orgId),
          eq(shiftAssignments.id, assignmentId),
          isNull(shiftAssignments.deletedAt),
        ),
      );
    if (!row) throw notFound('That assignment');
    requireSiteScope(access, row.shift.siteId);
    await tx
      .update(shiftAssignments)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(shiftAssignments.orgId, ctx.orgId), eq(shiftAssignments.id, assignmentId)));
    await markChanged(tx, ctx.orgId, row.shift.siteId, row.shift.weekStart);
    await logActivity(tx, ctx, {
      verb: 'shift.unassigned',
      entityType: 'shift',
      entityId: row.shift.id,
      before: { personId: row.assignment.personId },
    });
  });
});

export interface BulkAssignInput {
  readonly siteId: string;
  readonly weekStart: string;
  readonly templateId: string;
  readonly personIds: readonly string[];
  /** Leave out for every day the template has a shift this week. */
  readonly dates?: readonly string[] | null;
  readonly overrideReason?: string | null;
}

export interface BulkAssignResult {
  readonly assigned: number;
  readonly alreadyOn: number;
  /** People not put on a shift because a warning needs a reason and none was given. */
  readonly needReason: number;
  readonly withWarnings: number;
  readonly shifts: number;
}

/**
 * Puts a crew on a template's shifts for the whole week in one step (how a supervisor builds a
 * 40 person week in minutes). Shifts grow their headcount to fit. Missing template shifts are made.
 */
export const assignPeopleToTemplate = scoped(async function assignPeopleToTemplate(
  ctx: DomainContext,
  input: BulkAssignInput,
  options: { readonly isSample?: boolean } = {},
  existing?: Executor,
): Promise<BulkAssignResult> {
  const access = await draftAccess(ctx, input.siteId);
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) throw invalid('Pick at least one person.');
  if (personIds.length > 200) throw invalid('Pick up to 200 people at a time.');
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const [template] = await loadTemplates(tx, ctx.orgId, site.id, [input.templateId]);
    if (!template)
      throw invalid('Pick a template at this site.', { templateId: 'That template is not at this site.' });
    requireDaysInWeek(weekStart, input.dates);
    const wanted = input.dates ? new Set(input.dates) : null;
    const dates = templateDates(weekStart, template.weekdays).filter((date) => !wanted || wanted.has(date));
    if (dates.length === 0) throw invalid('That template has no shift on the days you picked.');
    await ensureWeek(tx, ctx.orgId, site.id, weekStart, options.isSample ?? false);
    await requirePeopleInScope(tx, ctx.orgId, access, personIds);
    const limit = await weeklyLimit(tx, ctx.orgId, site.id, weekStart);
    let assigned = 0;
    let alreadyOn = 0;
    let needReason = 0;
    let withWarnings = 0;
    for (const workDate of dates) {
      let [shift] = await tx
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.orgId, ctx.orgId),
            eq(shifts.siteId, site.id),
            eq(shifts.templateId, template.id),
            eq(shifts.workDate, workDate),
            eq(shifts.status, 'active'),
            isNull(shifts.deletedAt),
          ),
        )
        .limit(1)
        .for('update');
      shift ??= await insertShift(tx, ctx, site, {
        workDate,
        startTime: template.startTime,
        endTime: template.endTime,
        unpaidBreakMinutes: template.unpaidBreakMinutes,
        headcount: template.defaultHeadcount,
        areaId: template.areaId,
        templateId: template.id,
        isSample: options.isSample,
      });
      const onIt = new Set(
        (
          await tx
            .select({ personId: shiftAssignments.personId })
            .from(shiftAssignments)
            .where(
              and(
                eq(shiftAssignments.orgId, ctx.orgId),
                eq(shiftAssignments.shiftId, shift.id),
                isNull(shiftAssignments.deletedAt),
              ),
            )
        ).map((row) => row.personId),
      );
      for (const personId of personIds) {
        if (onIt.has(personId)) {
          alreadyOn += 1;
          continue;
        }
        try {
          const made = await insertAssignment(tx, ctx, shift, personId, {
            growHeadcount: true,
            overrideReason: input.overrideReason,
            isSample: options.isSample,
            weeklyLimit: limit,
          });
          assigned += 1;
          if (made.warnings.length > 0) withWarnings += 1;
          // The headcount may have grown: read the row again for the next person.
          [shift] = await tx
            .select()
            .from(shifts)
            .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, shift.id)));
        } catch (error) {
          if (isDomainError(error) && error.fields?.overrideReason && !isReason(input.overrideReason)) {
            needReason += 1;
            continue;
          }
          throw error;
        }
      }
    }
    await markChanged(tx, ctx.orgId, site.id, weekStart);
    if (!options.isSample)
      await logActivity(tx, ctx, {
        verb: 'schedule.crew_assigned',
        entityType: 'schedule_week',
        after: {
          siteId: site.id,
          weekStart,
          templateId: template.id,
          people: personIds.length,
          assigned,
          needReason,
        },
      });
    return { assigned, alreadyOn, needReason, withWarnings, shifts: dates.length };
  }, existing);
});

/* Copy and clear -------------------------------------------------------------------------------- */

/**
 * Copies last week's shifts and people into this week, at the same local times (so a daylight
 * saving change keeps 6:00 AM at 6:00 AM). Refuses a week that already has shifts. Ended people
 * are left off; a person whose copy would need a reason keeps the reason they had.
 */
export const copyLastWeek = scoped(async function copyLastWeek(
  ctx: DomainContext,
  input: { readonly siteId: string; readonly weekStart: string },
): Promise<{ readonly shifts: number; readonly people: number; readonly leftOff: number }> {
  await draftAccess(ctx, input.siteId);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const previous = addDays(weekStart, -7);
    const target = await ensureWeek(tx, ctx.orgId, site.id, weekStart);
    const [has] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, site.id),
          eq(shifts.weekStart, weekStart),
          isNull(shifts.deletedAt),
        ),
      );
    if ((has?.n ?? 0) > 0)
      throw conflict('This week already has shifts. Clear the draft first, or add shifts from templates.');
    const source = await tx
      .select()
      .from(shifts)
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, site.id),
          eq(shifts.weekStart, previous),
          eq(shifts.status, 'active'),
          isNull(shifts.deletedAt),
        ),
      )
      .orderBy(asc(shifts.startAt));
    if (source.length === 0) throw invalid('Last week has no shifts to copy.');
    const assigned = await tx
      .select()
      .from(shiftAssignments)
      .where(
        and(
          eq(shiftAssignments.orgId, ctx.orgId),
          inArray(
            shiftAssignments.shiftId,
            source.map((shift) => shift.id),
          ),
          isNull(shiftAssignments.deletedAt),
        ),
      )
      .orderBy(asc(shiftAssignments.createdAt));
    const limit = await weeklyLimit(tx, ctx.orgId, site.id, weekStart);
    let peopleCount = 0;
    let leftOff = 0;
    for (const old of source) {
      const made = await insertShift(tx, ctx, site, {
        workDate: addDays(old.workDate, 7),
        startTime: clockOf(old.startAt, site.timezone),
        endTime: clockOf(old.endAt, site.timezone),
        unpaidBreakMinutes: old.unpaidBreakMinutes,
        headcount: old.headcount,
        areaId: old.areaId,
        templateId: old.templateId,
        note: old.note,
      });
      if (old.leadPersonId)
        await tx
          .update(shifts)
          .set({ leadPersonId: old.leadPersonId })
          .where(and(eq(shifts.orgId, ctx.orgId), eq(shifts.id, made.id)));
      for (const row of assigned.filter((entry) => entry.shiftId === old.id)) {
        try {
          await insertAssignment(tx, ctx, made, row.personId, {
            overrideReason: row.overrideReason,
            weeklyLimit: limit,
          });
          peopleCount += 1;
        } catch (error) {
          if (!isDomainError(error)) throw error;
          // Ended, removed or now not cleared without a reason: left off, the slot stays open.
          leftOff += 1;
        }
      }
    }
    await markChanged(tx, ctx.orgId, site.id, weekStart);
    await logActivity(tx, ctx, {
      verb: 'schedule.copied',
      entityType: 'schedule_week',
      entityId: target.id,
      after: {
        siteId: site.id,
        weekStart,
        from: previous,
        shifts: source.length,
        people: peopleCount,
        leftOff,
      },
    });
    return { shifts: source.length, people: peopleCount, leftOff };
  });
});

/** Clears a draft week that was never published. A published week keeps its shifts: edit them, then send the changes. */
export const clearDraft = scoped(async function clearDraft(
  ctx: DomainContext,
  input: { readonly siteId: string; readonly weekStart: string },
): Promise<{ readonly shifts: number }> {
  await draftAccess(ctx, input.siteId);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    const weekStart = weekStartOf(input.weekStart, site.weekStart);
    const week = await lockWeek(tx, ctx.orgId, site.id, weekStart);
    if (!week) return { shifts: 0 };
    if (week.publishCount > 0)
      throw conflict(
        'This week was published, so people already have it. Remove shifts one at a time, then send the changes.',
      );
    const now = new Date();
    const gone = await tx
      .update(shifts)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(shifts.orgId, ctx.orgId),
          eq(shifts.siteId, site.id),
          eq(shifts.weekStart, weekStart),
          isNull(shifts.deletedAt),
        ),
      )
      .returning({ id: shifts.id });
    if (gone.length > 0)
      await tx
        .update(shiftAssignments)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(shiftAssignments.orgId, ctx.orgId),
            inArray(
              shiftAssignments.shiftId,
              gone.map((row) => row.id),
            ),
            isNull(shiftAssignments.deletedAt),
          ),
        );
    await tx
      .update(scheduleWeeks)
      .set({ version: sql`${scheduleWeeks.version} + 1`, updatedAt: now })
      .where(and(eq(scheduleWeeks.orgId, ctx.orgId), eq(scheduleWeeks.id, week.id)));
    await logActivity(tx, ctx, {
      verb: 'schedule.cleared',
      entityType: 'schedule_week',
      entityId: week.id,
      before: { siteId: site.id, weekStart, shifts: gone.length },
    });
    return { shifts: gone.length };
  });
});
