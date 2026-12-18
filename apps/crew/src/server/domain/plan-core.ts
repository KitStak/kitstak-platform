/**
 * The labor plan engine over the database (docs/crew/SPEC.md 4.9 and 5.7): reads one site's inputs,
 * paces, plan days, default shift, people scheduled and the temp rate for a run of dates, and works each
 * day with the pure formula in `src/lib/plan.ts`. Readers, the schedule, Home and the day rollover's
 * snapshot all go through `planDays`, so they always agree.
 *
 * People scheduled (SPEC 4.9): distinct people on a live assignment of a published shift at the site that
 * day, minus people with approved full day time off. Unsent changes of a published week show as a second
 * number ("plus 2 in the draft"). **Choice (owner can change):** a week that was never published plans
 * against its draft, because nothing else exists yet and the supervisor builds it from this plan; the day
 * then says "in the draft, not published yet".
 *
 * Only schema imports and pure modules, so the attendance rollover can take snapshots without a cycle.
 */
import 'server-only';
import { planSources, type PlanWrites } from './plan-sources';
import { and, asc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import {
  laborClasses,
  planDays as planDaysTable,
  planInputs,
  planPaces,
  planSnapshots,
  publishedAssignments,
  publishedShifts,
  scheduleWeeks,
  settings,
  shiftAssignments,
  shiftTemplates,
  shifts,
  sites,
  timeOffRequests,
  type SnapshotInput,
} from '@/server/db/schema';
import {
  ACTIVITY_LABELS,
  ACTIVITY_UNITS,
  calcPlanDay,
  explainDay,
  gapState,
  isPlanActivity,
  pickPace,
  PACE_SOURCE_WORDS,
  unitsText,
  type GapState,
  type PaceRow,
  type PaceSource,
  type PlanActivity,
  type PlanCalcResult,
} from '@/lib/plan';
import type { SiblingUse } from '@kitstak/entitlements';
import { addDays } from '@/lib/dates';
import { readLoadedRate, readPulsePaces } from '@/server/integrations/readers';
import { weekStartOf } from '@/lib/time/zone';

export interface PlanSite {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string;
  readonly weekStart: number;
  readonly defaultTemplateId: string | null;
}

export interface PlanInputDto {
  readonly id: string;
  readonly label: string;
  readonly activity: PlanActivity;
  readonly activityLabel: string;
  readonly unitLabel: string;
  readonly units: string;
  readonly unitsText: string;
  /** The pace typed on the row (null = looked up). */
  readonly rowPace: string | null;
  /** The pace used, or null when none was found. */
  readonly pace: string | null;
  readonly paceSource: PaceSource;
  readonly paceWords: string;
  readonly paceSince: string | null;
  readonly setupHours: string;
  /** Direct hours of this row in hundredths, or null without a pace. */
  readonly directHours100: number | null;
  readonly source: string;
  readonly readOnly: boolean;
  readonly sourceRef: string | null;
  readonly note: string | null;
  readonly lockedFields: readonly string[];
  readonly version: number;
}

export interface PlanDayDto {
  readonly date: string;
  readonly inputs: readonly PlanInputDto[];
  readonly hasWork: boolean;
  readonly calc: PlanCalcResult;
  readonly state: GapState;
  readonly explain: string;
  readonly scheduled: number;
  /** True when the week was never published and the count comes from its draft. */
  readonly scheduledFromDraft: boolean;
  /** People in unsent changes of a published week ("plus 2 in the draft"). */
  readonly draftExtra: number;
  readonly weekStatus: 'none' | 'draft' | 'published';
  readonly indirectTyped: string | null;
  readonly note: string | null;
  /** null for readers who may not see pay (SPEC 4.9: temp cost shows only to pay readers). */
  readonly tempCostCents: number | null;
}

export interface TempRate {
  readonly classId: string;
  readonly className: string;
  readonly cents: number;
  /** True for the Crew wage ("wage only, not the real cost"); false for the Pulse real cost of an hour. */
  readonly wageOnly: boolean;
}

/**
 * The temp class's real cost of an hour from Pulse (SPEC 8.2: rates stay in Pulse), when the class
 * mirrors a Pulse class and the reader may see wages in Pulse. Null otherwise. It is shown beside the
 * plan as a second number only: the plan itself always prices people short at the Crew wage, so every
 * pay reader sees the same totals (round 1 review: the owner and payroll saw different temp costs).
 */
async function pulseTempRate(
  executor: Executor,
  orgId: string,
  userId: string,
  siteId: string,
  date: string,
): Promise<TempRate | null> {
  const [setting] = await executor
    .select({ classId: settings.planTempClassId })
    .from(settings)
    .where(eq(settings.orgId, orgId));
  const classes = await executor
    .select()
    .from(laborClasses)
    .where(
      and(eq(laborClasses.orgId, orgId), isNull(laborClasses.deletedAt), isNull(laborClasses.archivedAt)),
    )
    .orderBy(asc(laborClasses.name));
  const chosen =
    (setting?.classId ? classes.find((row) => row.id === setting.classId) : undefined) ??
    classes.find((row) => row.kind === 'temp_agency' && row.pulseLaborClassId !== null);
  if (!chosen?.pulseLaborClassId) return null;
  const [site] = await executor
    .select({ pulseSiteId: sites.pulseSiteId })
    .from(sites)
    .where(and(eq(sites.orgId, orgId), eq(sites.id, siteId)));
  // Shown beside the plan only and never saved, so a view only Pulse still gives it (CR-4 `read`).
  const answer = await readLoadedRate(
    { orgId, userId },
    { laborClassId: chosen.pulseLaborClassId, pulseSiteId: site?.pulseSiteId ?? null, date },
    'read',
  ).catch(() => null);
  if (!answer?.available || answer.source === 'none') return null;
  return { classId: chosen.id, className: chosen.name, cents: answer.loadedRateCents, wageOnly: false };
}

export interface ShiftBasis {
  readonly templateId: string;
  readonly templateName: string;
  readonly paidMinutes: number;
}

function parseClock(text: string): number {
  const [h, m] = text.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** The site's default shift template and its paid minutes (span minus the unpaid break), or null. */
export async function defaultShift(
  executor: Executor,
  orgId: string,
  site: PlanSite,
): Promise<ShiftBasis | null> {
  const where = site.defaultTemplateId
    ? and(
        eq(shiftTemplates.orgId, orgId),
        eq(shiftTemplates.id, site.defaultTemplateId),
        isNull(shiftTemplates.deletedAt),
        isNull(shiftTemplates.archivedAt),
      )
    : undefined;
  if (!where) return null;
  const [row] = await executor.select().from(shiftTemplates).where(where);
  if (!row) return null;
  const start = parseClock(row.startTime);
  const end = parseClock(row.endTime);
  const span = end > start ? end - start : end + 1440 - start;
  return {
    templateId: row.id,
    templateName: row.name,
    paidMinutes: Math.max(0, span - row.unpaidBreakMinutes),
  };
}

/** The temp labor class and its typed wage (pay readers only). Falls back to the first temp agency class with a wage. */
export async function tempRate(executor: Executor, orgId: string): Promise<TempRate | null> {
  const [setting] = await executor
    .select({ classId: settings.planTempClassId })
    .from(settings)
    .where(eq(settings.orgId, orgId));
  const classes = await executor
    .select()
    .from(laborClasses)
    .where(
      and(eq(laborClasses.orgId, orgId), isNull(laborClasses.deletedAt), isNull(laborClasses.archivedAt)),
    )
    .orderBy(asc(laborClasses.name));
  const chosen =
    (setting?.classId ? classes.find((row) => row.id === setting.classId) : undefined) ??
    classes.find((row) => row.kind === 'temp_agency' && row.wageCents !== null);
  if (!chosen || chosen.wageCents === null) return null;
  return { classId: chosen.id, className: chosen.name, cents: chosen.wageCents, wageOnly: true };
}

export async function indirectBpOf(executor: Executor, orgId: string): Promise<number> {
  const [row] = await executor
    .select({ bp: settings.indirectBp })
    .from(settings)
    .where(eq(settings.orgId, orgId));
  return row?.bp ?? 0;
}

export async function loadPaces(
  executor: Executor,
  orgId: string,
): Promise<(PaceRow & { readonly note: string | null; readonly version: number })[]> {
  const rows = await executor
    .select()
    .from(planPaces)
    .where(and(eq(planPaces.orgId, orgId), isNull(planPaces.deletedAt)))
    .orderBy(asc(planPaces.activity), asc(planPaces.effectiveFrom));
  return rows.map((row) => ({
    id: row.id,
    siteId: row.siteId,
    activity: row.activity,
    unitLabel: row.unitLabel,
    unitsPerLaborHour: row.unitsPerLaborHour,
    effectiveFrom: row.effectiveFrom,
    note: row.note,
    version: row.version,
  }));
}

interface ScheduledCount {
  readonly scheduled: number;
  readonly fromDraft: boolean;
  readonly draftExtra: number;
  readonly status: 'none' | 'draft' | 'published';
}

/** People scheduled per date at one site (see the file comment). */
export async function scheduledByDate(
  executor: Executor,
  orgId: string,
  site: PlanSite,
  dates: readonly string[],
): Promise<Map<string, ScheduledCount>> {
  const out = new Map<string, ScheduledCount>();
  if (dates.length === 0) return out;
  const from = dates[0]!;
  const to = dates.at(-1)!;
  // One after another: inside a transaction there is one connection.
  const weekRows = await executor
    .select({ weekStart: scheduleWeeks.weekStart, status: scheduleWeeks.status })
    .from(scheduleWeeks)
    .where(
      and(
        eq(scheduleWeeks.orgId, orgId),
        eq(scheduleWeeks.siteId, site.id),
        gte(scheduleWeeks.weekStart, addDays(from, -6)),
        lte(scheduleWeeks.weekStart, to),
      ),
    );
  const sent = await executor
    .select({ personId: publishedAssignments.personId, workDate: publishedShifts.workDate })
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
        eq(publishedShifts.siteId, site.id),
        eq(publishedShifts.status, 'active'),
        gte(publishedShifts.workDate, from),
        lte(publishedShifts.workDate, to),
      ),
    );
  const working = await executor
    .select({ personId: shiftAssignments.personId, workDate: shifts.workDate })
    .from(shiftAssignments)
    .innerJoin(shifts, and(eq(shifts.orgId, shiftAssignments.orgId), eq(shifts.id, shiftAssignments.shiftId)))
    .where(
      and(
        eq(shiftAssignments.orgId, orgId),
        isNull(shiftAssignments.deletedAt),
        isNull(shifts.deletedAt),
        eq(shifts.status, 'active'),
        eq(shifts.siteId, site.id),
        gte(shifts.workDate, from),
        lte(shifts.workDate, to),
      ),
    );
  const offs = await executor
    .select({
      personId: timeOffRequests.personId,
      startDate: timeOffRequests.startDate,
      endDate: timeOffRequests.endDate,
      minutesPerDay: timeOffRequests.minutesPerDay,
    })
    .from(timeOffRequests)
    .where(
      and(
        eq(timeOffRequests.orgId, orgId),
        eq(timeOffRequests.status, 'approved'),
        lte(timeOffRequests.startDate, to),
        gte(timeOffRequests.endDate, from),
      ),
    );
  const weekStatus = new Map(
    weekRows.map((row) => [
      row.weekStart,
      row.status === 'published' ? ('published' as const) : ('draft' as const),
    ]),
  );
  const setsOf = (rows: readonly { personId: string; workDate: string }[]) => {
    const map = new Map<string, Set<string>>();
    for (const row of rows) map.set(row.workDate, (map.get(row.workDate) ?? new Set()).add(row.personId));
    return map;
  };
  const sentBy = setsOf(sent);
  const workingBy = setsOf(working);
  for (const date of dates) {
    // Approved full day time off takes a person out of the count (a part day keeps them).
    const out_ = new Set(
      offs
        .filter((off) => off.minutesPerDay === null && off.startDate <= date && off.endDate >= date)
        .map((off) => off.personId),
    );
    const keep = (people: Set<string> | undefined) => [...(people ?? [])].filter((id) => !out_.has(id));
    const status = weekStatus.get(weekStartOf(date, site.weekStart)) ?? 'none';
    if (status === 'published') {
      const sentPeople = new Set(keep(sentBy.get(date)));
      const extra = keep(workingBy.get(date)).filter((id) => !sentPeople.has(id)).length;
      out.set(date, { scheduled: sentPeople.size, fromDraft: false, draftExtra: extra, status });
    } else {
      out.set(date, {
        scheduled: keep(workingBy.get(date)).length,
        fromDraft: status === 'draft',
        draftExtra: 0,
        status,
      });
    }
  }
  return out;
}

export interface PlanRunOptions {
  /** Reader may see pay: temp cost is worked out. */
  readonly canSeePay: boolean;
  /** The reader, so the temp cost can use the Pulse real cost of an hour when they may see it there. */
  readonly userId?: string | null;
  /**
   * How the run uses sibling plan inputs and Pulse job paces (CR-4). `write`, the default, is full access only, for a run
   * that is saved (the morning snapshot). A page that only shows the plan passes `read`, so a view
   * only Pulse still gives the paces of the jobs rows are linked to.
   */
  readonly pulseUse?: SiblingUse;
  readonly writes?: PlanWrites;
}

export interface PlanRun {
  readonly days: readonly PlanDayDto[];
  readonly shift: ShiftBasis | null;
  readonly tempRate: TempRate | null;
  /** Pulse's real cost of a temp hour, for readers who may see it in Pulse. Never used for the totals. */
  readonly loadedRate: TempRate | null;
  readonly indirectBp: number;
}

/** Works the plan for a run of dates at one site. */
export async function planDays(
  executor: Executor,
  orgId: string,
  site: PlanSite,
  dates: readonly string[],
  options: PlanRunOptions,
): Promise<PlanRun> {
  if (dates.length === 0) return { days: [], shift: null, tempRate: null, loadedRate: null, indirectBp: 0 };
  const from = dates[0]!;
  const to = dates.at(-1)!;
  const shift = await defaultShift(executor, orgId, site);
  const rate = options.canSeePay ? await tempRate(executor, orgId) : null;
  const loadedRate =
    options.canSeePay && options.userId
      ? await pulseTempRate(executor, orgId, options.userId, site.id, from)
      : null;
  const bp = await indirectBpOf(executor, orgId);
  const paces = await loadPaces(executor, orgId);
  const sources =
    options.writes?.orgId === orgId ? options.writes : await planSources(orgId, options.pulseUse);
  const inputRows = await executor
    .select()
    .from(planInputs)
    .where(
      and(
        eq(planInputs.orgId, orgId),
        eq(planInputs.siteId, site.id),
        sources.inputs,
        isNull(planInputs.deletedAt),
        gte(planInputs.workDate, from),
        lte(planInputs.workDate, to),
      ),
    )
    .orderBy(asc(planInputs.workDate), asc(planInputs.createdAt));
  const dayRows = await executor
    .select()
    .from(planDaysTable)
    .where(
      and(
        eq(planDaysTable.orgId, orgId),
        eq(planDaysTable.siteId, site.id),
        gte(planDaysTable.workDate, from),
        lte(planDaysTable.workDate, to),
      ),
    );
  const counts = await scheduledByDate(executor, orgId, site, dates);
  // Rows linked to a Pulse job take the job's target pace when no pace is typed (SPEC 8.2 flow in). Quiet when Pulse is absent.
  const jobIds = [
    ...new Set(
      inputRows
        .filter((row) => row.pulseJobId && row.unitsPerLaborHour === null)
        .map((row) => row.pulseJobId!),
    ),
  ];
  const pulsePaces =
    jobIds.length > 0
      ? await readPulsePaces(orgId, jobIds, options.pulseUse ?? 'write').catch(
          () => new Map<string, { unitsPerLaborHour: string | null }>(),
        )
      : new Map<string, { unitsPerLaborHour: string | null }>();
  const days = dates.map((date): PlanDayDto => {
    const rows = inputRows.filter((row) => row.workDate === date);
    const dayRow = dayRows.find((row) => row.workDate === date);
    const count = counts.get(date) ?? {
      scheduled: 0,
      fromDraft: false,
      draftExtra: 0,
      status: 'none' as const,
    };
    const picked = rows.map((row) => {
      const activity = isPlanActivity(row.activity) ? row.activity : 'other';
      const pulsePace = row.pulseJobId ? (pulsePaces.get(row.pulseJobId)?.unitsPerLaborHour ?? null) : null;
      return {
        row,
        activity,
        pick: pickPace(
          { pace: row.unitsPerLaborHour, pulsePace, siteId: site.id, activity, workDate: date },
          paces,
        ),
      };
    });
    const calc = calcPlanDay({
      inputs: picked.map(({ row, pick }) => ({
        key: row.id,
        units: row.units,
        pace: pick.pace,
        setupHours: row.setupHours,
      })),
      indirectHours: dayRow?.indirectHours ?? null,
      indirectBp: bp,
      shiftMinutes: shift?.paidMinutes ?? null,
      peopleScheduled: count.scheduled,
      tempRateCents: rate?.cents ?? null,
    });
    const hasWork =
      rows.length > 0 ||
      (dayRow?.indirectHours !== null &&
        dayRow?.indirectHours !== undefined &&
        Number(dayRow.indirectHours) > 0);
    return {
      date,
      inputs: picked.map(({ row, activity, pick }) => {
        const paceUnit = pick.paceId ? paces.find((pace) => pace.id === pick.paceId)?.unitLabel : undefined;
        return {
          id: row.id,
          label: row.label,
          activity,
          activityLabel: ACTIVITY_LABELS[activity],
          unitLabel: row.unitLabel ?? paceUnit ?? ACTIVITY_UNITS[activity],
          units: row.units,
          unitsText: unitsText(row.units),
          rowPace: row.unitsPerLaborHour,
          pace: pick.pace,
          paceSource: pick.source,
          paceWords: PACE_SOURCE_WORDS[pick.source],
          paceSince: pick.since,
          setupHours: row.setupHours,
          directHours100: calc.directByKey[row.id] ?? null,
          source: row.source,
          readOnly: sources.readOnly(row.source),
          sourceRef: row.sourceRef,
          note: row.note,
          lockedFields: row.lockedFields ?? [],
          version: row.version,
        };
      }),
      hasWork,
      calc,
      state: gapState(calc, hasWork),
      explain: hasWork ? explainDay(calc, count.scheduled) : 'No work is planned for this day yet.',
      scheduled: count.scheduled,
      scheduledFromDraft: count.fromDraft,
      draftExtra: count.draftExtra,
      weekStatus: count.status,
      indirectTyped: dayRow?.indirectHours ?? null,
      note: dayRow?.note ?? null,
      tempCostCents: options.canSeePay && hasWork ? calc.tempCostCents : null,
    };
  });
  return { days, shift, tempRate: rate, loadedRate, indirectBp: bp };
}

/* Snapshots: plan against actual -------------------------------------------------------------- */

/**
 * Takes the day's plan snapshot once (at the site's day start, from the rollover). A second call the same
 * day changes nothing, so the snapshot is what the plan said in the morning.
 */
export async function takePlanSnapshot(
  tx: Executor,
  orgId: string,
  site: PlanSite,
  workDate: string,
  writes?: PlanWrites,
): Promise<boolean> {
  const [day] = (await planDays(tx, orgId, site, [workDate], { canSeePay: false, writes })).days;
  if (!day || !day.hasWork) return false;
  const inputs: SnapshotInput[] = day.inputs.map((input) => ({
    label: input.label,
    activity: input.activity,
    units: input.units,
    pace: input.pace,
    setupHours: input.setupHours,
  }));
  const made = await tx
    .insert(planSnapshots)
    .values({
      orgId,
      siteId: site.id,
      workDate,
      hoursNeeded: (day.calc.hoursNeeded100 / 100).toFixed(2),
      shiftHours: day.calc.shiftHours100 === null ? null : (day.calc.shiftHours100 / 100).toFixed(2),
      peopleNeeded: day.calc.peopleNeeded,
      peopleScheduled: day.scheduled,
      inputs,
    })
    .onConflictDoNothing({ target: [planSnapshots.orgId, planSnapshots.siteId, planSnapshots.workDate] })
    .returning({ id: planSnapshots.id });
  return made.length > 0;
}

/** Fills the worked hours of snapshots for days the rollover has worked (from the time cards). */
export async function fillPlanActuals(
  tx: Executor,
  orgId: string,
  siteId: string,
  dates: readonly string[],
  workedMinutesByDate: ReadonlyMap<string, number>,
): Promise<number> {
  if (dates.length === 0) return 0;
  const rows = await tx
    .select({ id: planSnapshots.id, workDate: planSnapshots.workDate })
    .from(planSnapshots)
    .where(
      and(
        eq(planSnapshots.orgId, orgId),
        eq(planSnapshots.siteId, siteId),
        inArray(planSnapshots.workDate, [...dates]),
      ),
    );
  for (const row of rows) {
    const minutes = workedMinutesByDate.get(row.workDate) ?? 0;
    await tx
      .update(planSnapshots)
      .set({
        actualWorkedHours: (Math.round((minutes * 100) / 60) / 100).toFixed(2),
        actualFilledAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(planSnapshots.orgId, orgId), eq(planSnapshots.id, row.id)));
  }
  return rows.length;
}
