/**
 * The labor plan (docs/crew/SPEC.md 4.9, 5.7 and 6.1 `/plan`, `/plan/paces`): the page read, the gap beside
 * the schedule, Home's next three days, and the writes. Reading needs `plan:read` (leads and up, their sites
 * only); writing inputs, plan days, paces and new work coming needs `plan:manage` inside a supervisor's
 * sites. The temp cost and the temp wage are pay: they are worked out only for `pay:read` readers and set
 * only with `pay:manage`. "Fill the gap" writes the schedule, so it needs `schedule:draft`.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { planSources, planWrites, type PlanWrites } from './plan-sources';
import { and, asc, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  laborClasses,
  planDays as planDaysTable,
  planInputs,
  planPaces,
  planSignals,
  planSnapshots,
  settings,
  shifts,
  shiftTemplates,
  sites,
} from '@/server/db/schema';
import { conflict, invalid, notFound } from '@/server/errors';
import { addDays, isRealDate } from '@/lib/dates';
import {
  ACTIVITY_LABELS,
  ACTIVITY_UNITS,
  hours100Text,
  isPlanActivity,
  PLAN_ACTIVITIES,
  readDecimal,
  signalsByMonth,
  type PaceRow,
  type PlanActivity,
  type SignalMonth,
} from '@/lib/plan';
import { accessDenied, requireCrew, type CrewAccess } from './access';
import { exportFileName, toCsv } from '@/lib/csv/write';
import { PLAN_INPUT_COLUMNS } from '@/lib/csv/plan-inputs';
import { fromScaled, toScaled } from '@/lib/money';
import { assertVersion, cleanText, inTx, isUuid, todayInZone, type DomainContext } from './_shared';
import { logActivity } from './activity';
import { siteInScope } from './people';
import { loadSite, requireSiteScope } from './schedule-core';
import { createShift, scheduleSites, updateShift } from './schedule';
import {
  loadPaces,
  planDays,
  tempRate,
  type PlanDayDto,
  type PlanSite,
  type ShiftBasis,
  type TempRate,
} from './plan-core';
import { isAppConnected, readIndirectShare } from '@/server/integrations/readers';

/** How far ahead the plan looks (SPEC 6.1: next 14 days). */
export const PLAN_DAYS_AHEAD = 14;
/** Past days with plan against actual. */
export const PLAN_DAYS_BACK = 7;
/** How far ahead new work coming is read (SPEC 8.5: 120 days). */
export const SIGNAL_DAYS_AHEAD = 120;
/** "Use my last 90 days" reads Pulse over the 90 days before today (SPEC 8.2). */
export const INDIRECT_LOOKBACK_DAYS = 90;

const toPlanSite = (site: typeof sites.$inferSelect): PlanSite => ({
  id: site.id,
  code: site.code,
  name: site.name,
  timezone: site.timezone,
  weekStart: site.weekStart,
  defaultTemplateId: site.defaultTemplateId,
});

const datesFrom = (from: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => addDays(from, index));

const actor = (ctx: DomainContext) => (ctx.actorKind === 'user' ? ctx.userId : null);

/* Reading --------------------------------------------------------------------------------------- */

export interface PlanActualDto {
  readonly date: string;
  /** From the snapshot taken that morning, else the plan as it reads now. */
  readonly plannedHours100: number;
  readonly fromSnapshot: boolean;
  readonly peopleNeeded: number | null;
  readonly peopleScheduled: number;
  /** Worked hours from the time cards, in hundredths. */
  readonly workedHours100: number;
}

export interface SignalDto {
  readonly id: string;
  readonly title: string;
  readonly startDate: string;
  readonly peoplePerDay: string | null;
  readonly siteId: string | null;
  readonly siteName: string | null;
  readonly note: string | null;
  readonly fromCrm: boolean;
  readonly readOnly: boolean;
  readonly version: number;
}

export interface PlanPageDto {
  readonly sites: readonly { readonly id: string; readonly code: string; readonly name: string }[];
  readonly site: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly timezone: string;
  };
  readonly today: string;
  readonly days: readonly PlanDayDto[];
  readonly past: readonly PlanActualDto[];
  readonly shift: ShiftBasis | null;
  readonly templates: readonly { readonly id: string; readonly name: string; readonly paidMinutes: number }[];
  readonly indirectBp: number;
  /** Pay readers only; otherwise null and `payHidden` is true. */
  readonly tempRate: TempRate | null;
  /** Pulse's real cost of a temp hour (agency fee and burden in), for readers who may see it in Pulse. Shown beside the plan, never in its totals. */
  readonly loadedRate: TempRate | null;
  readonly tempClasses: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly wageCents: number | null;
  }[];
  readonly payHidden: boolean;
  readonly signals: readonly SignalDto[];
  readonly signalMonths: readonly SignalMonth[];
  readonly pacesCount: number;
  /** Paces in force for this site (its own and all sites), for the add work preview. */
  readonly paces: readonly PaceRow[];
  readonly can: {
    readonly manage: boolean;
    readonly fill: boolean;
    readonly pay: boolean;
    readonly payManage: boolean;
    readonly settings: boolean;
  };
  /** Pulse is connected, so "Use my last 90 days" can read the share of paid time not on a job. */
  readonly pulseConnected: boolean;
}

async function readableSite(
  ctx: DomainContext,
  access: CrewAccess,
  siteId: string | null | undefined,
): Promise<{ site: typeof sites.$inferSelect; visible: (typeof sites.$inferSelect)[] }> {
  const visible = await scheduleSites(db, ctx.orgId, access);
  if (visible.length === 0) throw notFound('A site');
  return { site: visible.find((entry) => entry.id === siteId) ?? visible[0]!, visible };
}

export const readPlanPage = scoped(async function readPlanPage(
  ctx: DomainContext,
  input: { readonly siteId?: string | null } = {},
): Promise<PlanPageDto> {
  const access = await requireCrew(ctx, 'plan:read');
  const { site, visible } = await readableSite(ctx, access, input.siteId);
  const pay = crewAllows(ctx, access, 'pay:read');
  const today = todayInZone(site.timezone);
  const planSite = toPlanSite(site);
  const run = await planDays(db, ctx.orgId, planSite, datesFrom(today, PLAN_DAYS_AHEAD), {
    canSeePay: pay,
    userId: ctx.userId,
    pulseUse: 'read',
  });
  const past = await readPlanActual(
    db,
    ctx.orgId,
    planSite,
    datesFrom(addDays(today, -PLAN_DAYS_BACK), PLAN_DAYS_BACK),
  );
  const templateRows = await db
    .select()
    .from(shiftTemplates)
    .where(
      and(
        eq(shiftTemplates.orgId, ctx.orgId),
        eq(shiftTemplates.siteId, site.id),
        isNull(shiftTemplates.deletedAt),
        isNull(shiftTemplates.archivedAt),
      ),
    )
    .orderBy(asc(shiftTemplates.startTime));
  const classes = pay
    ? await db
        .select()
        .from(laborClasses)
        .where(
          and(
            eq(laborClasses.orgId, ctx.orgId),
            isNull(laborClasses.deletedAt),
            isNull(laborClasses.archivedAt),
          ),
        )
        .orderBy(asc(laborClasses.name))
    : [];
  const sources = await planSources(ctx.orgId, 'read');
  const signalRows = await db
    .select({ signal: planSignals, siteName: sites.name })
    .from(planSignals)
    .leftJoin(sites, and(eq(sites.orgId, planSignals.orgId), eq(sites.id, planSignals.siteId)))
    .where(
      and(
        eq(planSignals.orgId, ctx.orgId),
        sources.signals,
        isNull(planSignals.deletedAt),
        gte(planSignals.startDate, addDays(today, -30)),
        lte(planSignals.startDate, addDays(today, SIGNAL_DAYS_AHEAD)),
      ),
    )
    .orderBy(asc(planSignals.startDate));
  const signals = signalRows
    .filter((row) => !row.signal.siteId || siteInScope(access, row.signal.siteId))
    .map(({ signal, siteName }) => ({
      id: signal.id,
      title: signal.title,
      startDate: signal.startDate,
      peoplePerDay: signal.peoplePerDay,
      siteId: signal.siteId,
      siteName,
      note: signal.note,
      fromCrm: signal.crmDealItemId !== null,
      readOnly: sources.crmReadOnly && (signal.source === 'crm' || signal.crmDealItemId !== null),
      version: signal.version,
    }));
  const paceRows = await loadPaces(db, ctx.orgId);
  const manage = crewAllows(ctx, access, 'plan:manage') && siteInScope(access, site.id);
  const pulseConnected = crewAllows(ctx, access, 'settings:manage')
    ? await isAppConnected(ctx.orgId, 'pulse')
    : false;
  return {
    sites: visible.map((entry) => ({ id: entry.id, code: entry.code, name: entry.name })),
    site: { id: site.id, code: site.code, name: site.name, timezone: site.timezone },
    today,
    days: run.days,
    past,
    shift: run.shift,
    templates: templateRows.map((row) => {
      const [sh, sm] = row.startTime.split(':').map(Number);
      const [eh, em] = row.endTime.split(':').map(Number);
      const start = (sh ?? 0) * 60 + (sm ?? 0);
      const end = (eh ?? 0) * 60 + (em ?? 0);
      return {
        id: row.id,
        name: row.name,
        paidMinutes: Math.max(0, (end > start ? end - start : end + 1440 - start) - row.unpaidBreakMinutes),
      };
    }),
    indirectBp: run.indirectBp,
    tempRate: pay ? run.tempRate : null,
    loadedRate: pay ? run.loadedRate : null,
    tempClasses: classes.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      wageCents: row.wageCents,
    })),
    payHidden: !pay,
    signals: signals.filter((signal) => signal.startDate >= today),
    signalMonths: signalsByMonth(signals.filter((signal) => signal.startDate >= today)),
    pacesCount: paceRows.length,
    paces: paceRows
      .filter((row) => row.siteId === null || row.siteId === site.id)
      .map(({ id, siteId, activity, unitLabel, unitsPerLaborHour, effectiveFrom }) => ({
        id,
        siteId,
        activity,
        unitLabel,
        unitsPerLaborHour,
        effectiveFrom,
      })),
    can: {
      manage,
      fill: crewAllows(ctx, access, 'schedule:draft') && siteInScope(access, site.id),
      pay,
      payManage: crewAllows(ctx, access, 'pay:manage'),
      settings: crewAllows(ctx, access, 'settings:manage'),
    },
    pulseConnected,
  };
});

/** Past days: the snapshot taken that morning (else the plan now) against worked hours from the time cards. */
async function readPlanActual(
  executor: Executor,
  orgId: string,
  site: PlanSite,
  dates: readonly string[],
): Promise<PlanActualDto[]> {
  if (dates.length === 0) return [];
  const snaps = await executor
    .select()
    .from(planSnapshots)
    .where(
      and(
        eq(planSnapshots.orgId, orgId),
        eq(planSnapshots.siteId, site.id),
        gte(planSnapshots.workDate, dates[0]!),
        lte(planSnapshots.workDate, dates.at(-1)!),
      ),
    );
  const live = await planDays(executor, orgId, site, dates, { canSeePay: false, pulseUse: 'read' });
  const worked = await executor.execute(
    sql`SELECT work_date::text AS date, COALESCE(sum(worked_minutes), 0)::int AS minutes FROM crew.time_days WHERE org_id = ${orgId} AND site_id = ${site.id} AND work_date BETWEEN ${dates[0]!} AND ${dates.at(-1)!} GROUP BY work_date`,
  );
  const workedBy = new Map(
    (worked.rows as { date: string; minutes: number }[]).map((row) => [row.date, row.minutes]),
  );
  const out: PlanActualDto[] = [];
  for (const date of dates) {
    const snap = snaps.find((row) => row.workDate === date);
    const day = live.days.find((row) => row.date === date);
    if (!snap && !day?.hasWork) continue;
    const minutes = workedBy.get(date) ?? 0;
    out.push({
      date,
      plannedHours100: snap ? Math.round(Number(snap.hoursNeeded) * 100) : (day?.calc.hoursNeeded100 ?? 0),
      fromSnapshot: Boolean(snap),
      peopleNeeded: snap ? snap.peopleNeeded : (day?.calc.peopleNeeded ?? null),
      peopleScheduled: snap ? snap.peopleScheduled : (day?.scheduled ?? 0),
      workedHours100:
        snap?.actualWorkedHours !== null && snap?.actualWorkedHours !== undefined
          ? Math.round(Number(snap.actualWorkedHours) * 100)
          : Math.round((minutes * 100) / 60),
    });
  }
  return out;
}

export interface PlanGapDto {
  readonly date: string;
  readonly hasWork: boolean;
  readonly peopleNeeded: number | null;
  readonly scheduled: number;
  readonly gap: number | null;
  readonly hoursNeeded100: number;
  /** Temp cost of the people short, in cents, for pay readers only (null otherwise or when no rate is known). */
  readonly tempCostCents: number | null;
}

/** The plan beside the schedule grid: people needed and the gap per day of a site week (plan readers only). */
export const readPlanGaps = scoped(async function readPlanGaps(
  ctx: DomainContext,
  siteId: string,
  dates: readonly string[],
): Promise<PlanGapDto[] | null> {
  const access = await requireCrew(ctx, 'plan:read').catch(() => null);
  if (!access || !siteInScope(access, siteId)) return null;
  const site = await loadSite(db, ctx.orgId, siteId);
  const canSeePay = crewAllows(ctx, access, 'pay:read');
  const run = await planDays(db, ctx.orgId, toPlanSite(site), dates, { canSeePay, pulseUse: 'read' });
  return run.days.map((day) => ({
    date: day.date,
    hasWork: day.hasWork,
    peopleNeeded: day.calc.peopleNeeded,
    scheduled: day.scheduled,
    gap: day.calc.gap,
    hoursNeeded100: day.calc.hoursNeeded100,
    tempCostCents: canSeePay ? day.calc.tempCostCents : null,
  }));
});

export interface HomePlanDay {
  readonly siteId: string;
  readonly siteName: string;
  readonly date: string;
  readonly gap: number;
  readonly peopleNeeded: number;
  readonly scheduled: number;
}

/** Home: days of the next 3 that are people short or extra, per site the reader may plan (SPEC 6.1). */
export const readHomePlan = scoped(async function readHomePlan(
  ctx: DomainContext,
): Promise<HomePlanDay[] | null> {
  const access = await requireCrew(ctx, 'plan:read').catch(() => null);
  if (!access) return null;
  const visible = await scheduleSites(db, ctx.orgId, access);
  const out: HomePlanDay[] = [];
  for (const site of visible) {
    const run = await planDays(db, ctx.orgId, toPlanSite(site), datesFrom(todayInZone(site.timezone), 3), {
      canSeePay: false,
      pulseUse: 'read',
    });
    for (const day of run.days) {
      if (!day.hasWork || day.calc.gap === null || day.calc.gap === 0 || day.calc.peopleNeeded === null)
        continue;
      out.push({
        siteId: site.id,
        siteName: site.name,
        date: day.date,
        gap: day.calc.gap,
        peopleNeeded: day.calc.peopleNeeded,
        scheduled: day.scheduled,
      });
    }
  }
  return out;
});

export interface PaceDto {
  readonly id: string;
  readonly siteId: string | null;
  readonly siteName: string;
  readonly activity: PlanActivity;
  readonly activityLabel: string;
  readonly unitLabel: string;
  readonly unitsPerLaborHour: string;
  readonly effectiveFrom: string;
  /** In force today (the latest dated on or before today for its site and activity). */
  readonly current: boolean;
  readonly note: string | null;
  readonly version: number;
}

export interface PacesPageDto {
  readonly paces: readonly PaceDto[];
  readonly sites: readonly { readonly id: string; readonly code: string; readonly name: string }[];
  readonly today: string;
  readonly canManage: boolean;
}

export const readPacesPage = scoped(async function readPacesPage(ctx: DomainContext): Promise<PacesPageDto> {
  const access = await requireCrew(ctx, 'plan:read');
  const visible = await scheduleSites(db, ctx.orgId, access);
  const names = new Map(visible.map((site) => [site.id, site.name]));
  const today = todayInZone(visible[0]?.timezone ?? 'UTC');
  const rows = (await loadPaces(db, ctx.orgId)).filter((row) => row.siteId === null || names.has(row.siteId));
  const currentIds = new Set<string>();
  const groups = new Map<string, typeof rows>();
  for (const row of rows)
    groups.set(`${row.siteId ?? ''}|${row.activity}`, [
      ...(groups.get(`${row.siteId ?? ''}|${row.activity}`) ?? []),
      row,
    ]);
  for (const group of groups.values()) {
    const live = group
      .filter((row) => row.effectiveFrom <= today)
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    if (live) currentIds.add(live.id);
  }
  return {
    paces: rows
      .map((row) => {
        const activity = isPlanActivity(row.activity) ? row.activity : 'other';
        return {
          id: row.id,
          siteId: row.siteId,
          siteName: row.siteId ? (names.get(row.siteId) ?? 'A site') : 'All sites',
          activity,
          activityLabel: ACTIVITY_LABELS[activity],
          unitLabel: row.unitLabel,
          unitsPerLaborHour: row.unitsPerLaborHour,
          effectiveFrom: row.effectiveFrom,
          current: currentIds.has(row.id),
          note: row.note,
          version: row.version,
        };
      })
      .sort(
        (a, b) =>
          a.activity.localeCompare(b.activity) ||
          a.siteName.localeCompare(b.siteName) ||
          (a.effectiveFrom < b.effectiveFrom ? 1 : -1),
      ),
    sites: visible.map((site) => ({ id: site.id, code: site.code, name: site.name })),
    today,
    canManage: crewAllows(ctx, access, 'plan:manage'),
  };
});

/* Writing: inputs -------------------------------------------------------------------------------- */

async function manageSite(ctx: DomainContext, siteId: string): Promise<CrewAccess> {
  const access = await requireCrew(ctx, 'plan:manage');
  requireSiteScope(access, siteId);
  return access;
}

export interface PlanInputInput {
  readonly id?: string | null;
  readonly siteId: string;
  readonly workDate: string;
  readonly label: string;
  readonly activity: string;
  readonly unitLabel?: string | null;
  readonly units: string | number;
  /** Blank or null = look the pace up. */
  readonly unitsPerLaborHour?: string | number | null;
  readonly setupHours?: string | number | null;
  readonly note?: string | null;
  readonly version?: number | null;
}

interface CleanInput {
  readonly label: string;
  readonly activity: PlanActivity;
  readonly unitLabel: string | null;
  readonly units: string;
  readonly pace: string | null;
  readonly setupHours: string;
  readonly note: string | null;
}

export function cleanPlanInput(
  input: Omit<PlanInputInput, 'siteId' | 'workDate' | 'id' | 'version'>,
): CleanInput {
  const fields: Record<string, string> = {};
  const label = cleanText(input.label);
  if (!label || label.length > 120) fields.label = 'Name the work, like "Kit A100 builds".';
  if (!isPlanActivity(input.activity)) fields.activity = 'Pick the kind of work.';
  const units = readDecimal(input.units, { places: 3, min: 0, max: 99_999_999_999 });
  if (!units.ok) fields.units = units.message;
  const paceText =
    input.unitsPerLaborHour === null || input.unitsPerLaborHour === undefined
      ? ''
      : String(input.unitsPerLaborHour).trim();
  const pace = paceText === '' ? null : readDecimal(paceText, { places: 3, above: 0, max: 999_999_999 });
  if (pace && !pace.ok) fields.unitsPerLaborHour = pace.message;
  const setupText =
    input.setupHours === null || input.setupHours === undefined || String(input.setupHours).trim() === ''
      ? '0'
      : String(input.setupHours);
  const setup = readDecimal(setupText, { places: 2, min: 0, max: 9999 });
  if (!setup.ok) fields.setupHours = setup.message;
  const unitLabel = cleanText(input.unitLabel ?? null);
  if (unitLabel && unitLabel.length > 30) fields.unitLabel = 'Use a short word, like kits.';
  const note = cleanText(input.note ?? null);
  if (note && note.length > 500) fields.note = 'Keep the note under 500 letters.';
  if (Object.keys(fields).length > 0) throw invalid('Some fields need another look.', fields);
  return {
    label: label!,
    activity: input.activity as PlanActivity,
    unitLabel,
    units: (units as { value: string }).value,
    pace: pace ? (pace as { value: string }).value : null,
    setupHours: (setup as { value: string }).value,
    note,
  };
}

/** Adds or changes one typed plan input. Inputs from another app keep their locked fields. */
export const savePlanInput = scoped(async function savePlanInput(
  ctx: DomainContext,
  input: PlanInputInput,
  options: {
    readonly source?: string;
    readonly sourceRef?: string | null;
    readonly importBatchId?: string | null;
    readonly isSample?: boolean;
  } = {},
  existing?: { tx: Executor; access: CrewAccess; sources: PlanWrites },
): Promise<{ readonly id: string; readonly version: number }> {
  const access = existing?.access ?? (await requireCrew(ctx, 'plan:manage'));
  requireSiteScope(access, input.siteId);
  const sources = existing?.sources ?? (input.id ? await planWrites(ctx.orgId) : null);
  if (!isRealDate(input.workDate)) throw invalid('Pick a day.', { workDate: 'Use a date like 2026-12-08.' });
  const clean = cleanPlanInput(input);
  return inTx(async (tx) => {
    const site = await loadSite(tx, ctx.orgId, input.siteId);
    if (input.id) {
      if (!isUuid(input.id) || sources?.orgId !== ctx.orgId) throw notFound('That plan row');
      const [current] = await tx
        .select()
        .from(planInputs)
        .where(
          and(
            eq(planInputs.orgId, ctx.orgId),
            eq(planInputs.id, input.id),
            isNull(planInputs.deletedAt),
            sources.inputs,
          ),
        )
        .for('update');
      if (!current) throw notFound('That plan row');
      requireSiteScope(access, current.siteId);
      assertVersion(current.version, input.version);
      const locked = new Set(current.lockedFields ?? []);
      const keep = <T>(field: string, next: T, prev: T): T => (locked.has(field) ? prev : next);
      const [saved] = await tx
        .update(planInputs)
        .set({
          siteId: site.id,
          workDate: keep('work_date', input.workDate, current.workDate),
          label: keep('label', clean.label, current.label),
          activity: clean.activity,
          unitLabel: clean.unitLabel,
          units: keep('units', clean.units, current.units),
          unitsPerLaborHour: clean.pace,
          setupHours: clean.setupHours,
          note: clean.note,
          updatedBy: actor(ctx),
          updatedAt: new Date(),
          version: sql`${planInputs.version} + 1`,
        })
        .where(and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.id, current.id)))
        .returning({ id: planInputs.id, version: planInputs.version });
      await logActivity(tx, ctx, {
        verb: 'plan.input_changed',
        entityType: 'plan_input',
        entityId: current.id,
        before: {
          label: current.label,
          units: current.units,
          pace: current.unitsPerLaborHour,
          setupHours: current.setupHours,
          workDate: current.workDate,
        },
        after: {
          label: clean.label,
          units: clean.units,
          pace: clean.pace,
          setupHours: clean.setupHours,
          workDate: input.workDate,
        },
      });
      return { id: saved!.id, version: saved!.version };
    }
    const [made] = await tx
      .insert(planInputs)
      .values({
        orgId: ctx.orgId,
        siteId: site.id,
        workDate: input.workDate,
        label: clean.label,
        activity: clean.activity,
        unitLabel: clean.unitLabel,
        units: clean.units,
        unitsPerLaborHour: clean.pace,
        setupHours: clean.setupHours,
        note: clean.note,
        source: options.source ?? 'manual',
        sourceRef: options.sourceRef ?? null,
        importBatchId: options.importBatchId ?? null,
        isSample: options.isSample ?? false,
        createdBy: actor(ctx),
        updatedBy: actor(ctx),
      })
      .returning({ id: planInputs.id, version: planInputs.version });
    await logActivity(tx, ctx, {
      verb: 'plan.input_added',
      entityType: 'plan_input',
      entityId: made!.id,
      after: {
        siteId: site.id,
        workDate: input.workDate,
        label: clean.label,
        units: clean.units,
        pace: clean.pace,
        setupHours: clean.setupHours,
      },
    });
    return { id: made!.id, version: made!.version };
  }, existing?.tx);
});

export const removePlanInput = scoped(async function removePlanInput(
  ctx: DomainContext,
  inputId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'plan:manage');
  if (!isUuid(inputId)) throw notFound('That plan row');
  const sources = await planWrites(ctx.orgId);
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(planInputs)
      .where(
        and(
          eq(planInputs.orgId, ctx.orgId),
          eq(planInputs.id, inputId),
          isNull(planInputs.deletedAt),
          sources.inputs,
        ),
      )
      .for('update');
    if (!current) throw notFound('That plan row');
    requireSiteScope(access, current.siteId);
    await tx
      .update(planInputs)
      .set({
        deletedAt: new Date(),
        updatedBy: actor(ctx),
        updatedAt: new Date(),
        version: sql`${planInputs.version} + 1`,
      })
      .where(and(eq(planInputs.orgId, ctx.orgId), eq(planInputs.id, inputId)));
    await logActivity(tx, ctx, {
      verb: 'plan.input_removed',
      entityType: 'plan_input',
      entityId: inputId,
      before: { label: current.label, units: current.units, workDate: current.workDate },
    });
  });
});

/** Time not on a job typed for one day (null goes back to the percent), and a note for the day. */
export const savePlanDay = scoped(async function savePlanDay(
  ctx: DomainContext,
  input: {
    readonly siteId: string;
    readonly workDate: string;
    readonly indirectHours?: string | number | null;
    readonly note?: string | null;
  },
): Promise<void> {
  await manageSite(ctx, input.siteId);
  if (!isRealDate(input.workDate)) throw invalid('Pick a day.', { workDate: 'Use a date like 2026-12-08.' });
  const text =
    input.indirectHours === null || input.indirectHours === undefined
      ? ''
      : String(input.indirectHours).trim();
  const hours = text === '' ? null : readDecimal(text, { places: 2, min: 0, max: 9999 });
  if (hours && !hours.ok) throw invalid('Some fields need another look.', { indirectHours: hours.message });
  const note = cleanText(input.note ?? null);
  if (note && note.length > 500)
    throw invalid('Keep the note under 500 letters.', { note: 'Keep the note under 500 letters.' });
  await inTx(async (tx) => {
    await loadSite(tx, ctx.orgId, input.siteId);
    const value = hours ? (hours as { value: string }).value : null;
    const [before] = await tx
      .select()
      .from(planDaysTable)
      .where(
        and(
          eq(planDaysTable.orgId, ctx.orgId),
          eq(planDaysTable.siteId, input.siteId),
          eq(planDaysTable.workDate, input.workDate),
        ),
      );
    await tx
      .insert(planDaysTable)
      .values({
        orgId: ctx.orgId,
        siteId: input.siteId,
        workDate: input.workDate,
        indirectHours: value,
        note,
        updatedBy: actor(ctx),
      })
      .onConflictDoUpdate({
        target: [planDaysTable.orgId, planDaysTable.siteId, planDaysTable.workDate],
        set: { indirectHours: value, note, updatedBy: actor(ctx), updatedAt: new Date() },
      });
    await logActivity(tx, ctx, {
      verb: 'plan.day_saved',
      entityType: 'plan_day',
      entityId: null,
      before: before ? { indirectHours: before.indirectHours, note: before.note } : null,
      after: { siteId: input.siteId, workDate: input.workDate, indirectHours: value, note },
    });
  });
});

/* Writing: paces --------------------------------------------------------------------------------- */

export interface PaceInput {
  readonly id?: string | null;
  readonly siteId?: string | null;
  readonly activity: string;
  readonly unitLabel?: string | null;
  readonly unitsPerLaborHour: string | number;
  readonly effectiveFrom: string;
  readonly note?: string | null;
  readonly version?: number | null;
}

export const savePace = scoped(async function savePace(
  ctx: DomainContext,
  input: PaceInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'plan:manage');
  const siteId = input.siteId || null;
  // A pace for every site changes the plan of sites a limited supervisor does not run.
  if (siteId === null && access.siteIds)
    throw invalid('Pick one of your sites. A pace for all sites needs someone who runs every site.', {
      siteId: 'Pick one of your sites.',
    });
  if (siteId) requireSiteScope(access, siteId);
  const fields: Record<string, string> = {};
  if (!isPlanActivity(input.activity)) fields.activity = 'Pick the kind of work.';
  const pace = readDecimal(input.unitsPerLaborHour, { places: 3, above: 0, max: 999_999_999 });
  if (!pace.ok) fields.unitsPerLaborHour = pace.message;
  if (!isRealDate(input.effectiveFrom)) fields.effectiveFrom = 'Use a date like 2026-12-01.';
  const unitLabel =
    cleanText(input.unitLabel ?? null) ??
    (isPlanActivity(input.activity) ? ACTIVITY_UNITS[input.activity] : 'units');
  if (unitLabel.length > 30) fields.unitLabel = 'Use a short word, like kits.';
  const note = cleanText(input.note ?? null);
  if (note && note.length > 500) fields.note = 'Keep the note under 500 letters.';
  if (Object.keys(fields).length > 0) throw invalid('Some fields need another look.', fields);
  const value = (pace as { value: string }).value;
  return inTx(async (tx) => {
    if (siteId) await loadSite(tx, ctx.orgId, siteId);
    if (input.id) {
      if (!isUuid(input.id)) throw notFound('That pace');
      const [current] = await tx
        .select()
        .from(planPaces)
        .where(and(eq(planPaces.orgId, ctx.orgId), eq(planPaces.id, input.id), isNull(planPaces.deletedAt)))
        .for('update');
      if (!current) throw notFound('That pace');
      if (current.siteId) requireSiteScope(access, current.siteId);
      assertVersion(current.version, input.version);
      await tx
        .update(planPaces)
        .set({
          siteId,
          activity: input.activity,
          unitLabel,
          unitsPerLaborHour: value,
          effectiveFrom: input.effectiveFrom,
          note,
          updatedBy: actor(ctx),
          updatedAt: new Date(),
          version: sql`${planPaces.version} + 1`,
        })
        .where(and(eq(planPaces.orgId, ctx.orgId), eq(planPaces.id, current.id)));
      await logActivity(tx, ctx, {
        verb: 'plan.pace_changed',
        entityType: 'plan_pace',
        entityId: current.id,
        before: {
          activity: current.activity,
          unitsPerLaborHour: current.unitsPerLaborHour,
          effectiveFrom: current.effectiveFrom,
          siteId: current.siteId,
        },
        after: {
          activity: input.activity,
          unitsPerLaborHour: value,
          effectiveFrom: input.effectiveFrom,
          siteId,
        },
      });
      return { id: current.id };
    }
    const [made] = await tx
      .insert(planPaces)
      .values({
        orgId: ctx.orgId,
        siteId,
        activity: input.activity,
        unitLabel,
        unitsPerLaborHour: value,
        effectiveFrom: input.effectiveFrom,
        note,
        isSample: options.isSample ?? false,
        createdBy: actor(ctx),
        updatedBy: actor(ctx),
      })
      .returning({ id: planPaces.id });
    await logActivity(tx, ctx, {
      verb: 'plan.pace_added',
      entityType: 'plan_pace',
      entityId: made!.id,
      after: {
        activity: input.activity,
        unitsPerLaborHour: value,
        effectiveFrom: input.effectiveFrom,
        siteId,
      },
    });
    return { id: made!.id };
  });
});

export const removePace = scoped(async function removePace(
  ctx: DomainContext,
  paceId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'plan:manage');
  if (!isUuid(paceId)) throw notFound('That pace');
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(planPaces)
      .where(and(eq(planPaces.orgId, ctx.orgId), eq(planPaces.id, paceId), isNull(planPaces.deletedAt)))
      .for('update');
    if (!current) throw notFound('That pace');
    if (current.siteId) requireSiteScope(access, current.siteId);
    else if (access.siteIds) throw invalid('A pace for all sites needs someone who runs every site.');
    await tx
      .update(planPaces)
      .set({
        deletedAt: new Date(),
        updatedBy: actor(ctx),
        updatedAt: new Date(),
        version: sql`${planPaces.version} + 1`,
      })
      .where(and(eq(planPaces.orgId, ctx.orgId), eq(planPaces.id, paceId)));
    await logActivity(tx, ctx, {
      verb: 'plan.pace_removed',
      entityType: 'plan_pace',
      entityId: paceId,
      before: {
        activity: current.activity,
        unitsPerLaborHour: current.unitsPerLaborHour,
        effectiveFrom: current.effectiveFrom,
      },
    });
  });
});

/* Writing: plan settings ------------------------------------------------------------------------- */

/** Time not on a job as a percent of direct hours, for days with no typed hours (`settings:manage`). */
export const setIndirectPercent = scoped(async function setIndirectPercent(
  ctx: DomainContext,
  input: { readonly percent: string | number },
): Promise<{ readonly indirectBp: number }> {
  await requireCrew(ctx, 'settings:manage');
  const read = readDecimal(input.percent, { places: 2, min: 0, max: 100 });
  if (!read.ok) throw invalid('Some fields need another look.', { percent: read.message });
  const bp = Math.round(Number(read.value) * 100);
  await inTx(async (tx) => {
    const [before] = await tx
      .select({ bp: settings.indirectBp })
      .from(settings)
      .where(eq(settings.orgId, ctx.orgId));
    await tx
      .insert(settings)
      .values({ orgId: ctx.orgId, indirectBp: bp })
      .onConflictDoUpdate({ target: settings.orgId, set: { indirectBp: bp, updatedAt: new Date() } });
    await logActivity(tx, ctx, {
      verb: 'plan.indirect_set',
      entityType: 'settings',
      entityId: null,
      before: { indirectBp: before?.bp ?? 0 },
      after: { indirectBp: bp },
    });
  });
  return { indirectBp: bp };
});

export type IndirectFromPulse =
  | {
      readonly available: true;
      readonly percent: string | null;
      readonly paidHours: string;
      readonly notOnJobHours: string;
      readonly from: string;
      readonly to: string;
    }
  | { readonly available: false };

/** Basis points as the percent a person types: 1250 is "12.5", 800 is "8". */
export function bpToPercentText(bp: number): string {
  return String(Math.round(bp) / 100);
}

/**
 * "Use my last 90 days" (SPEC 8.2): the share of Pulse paid time that was not on a job over the 90
 * days before today, for the whole workspace (the percent is one setting for every site). Reads only,
 * so it changes nothing until the person saves. `available: false` when Pulse is not connected or the
 * read fails; `percent: null` when Pulse has no paid hours in the window.
 */
export const readIndirectFromPulse = scoped(async function readIndirectFromPulse(
  ctx: DomainContext,
): Promise<IndirectFromPulse> {
  const access = await requireCrew(ctx, 'settings:manage');
  const { site } = await readableSite(ctx, access, null);
  const today = todayInZone(site.timezone);
  const from = addDays(today, -INDIRECT_LOOKBACK_DAYS);
  const to = addDays(today, -1);
  const share = await readIndirectShare(ctx.orgId, { from, to, pulseSiteId: null });
  if (!share.available) return { available: false };
  return {
    available: true,
    percent: share.shareBp === null ? null : bpToPercentText(share.shareBp),
    paidHours: share.paidHours,
    notOnJobHours: share.notOnJobHours,
    from,
    to,
  };
});

/** The labor class temps are priced at and its typed hourly wage, for the temp cost (`pay:manage`). */
export const setTempRate = scoped(async function setTempRate(
  ctx: DomainContext,
  input: { readonly classId: string; readonly wage: string | number },
): Promise<void> {
  const access = await requireCrew(ctx, 'pay:manage');
  if (access.siteIds) throw accessDenied(access.role);
  if (!isUuid(input.classId)) throw invalid('Pick a labor class.', { classId: 'Pick a labor class.' });
  const wage = readDecimal(input.wage, { places: 2, min: 0, max: 10000 });
  if (!wage.ok) throw invalid('Some fields need another look.', { wage: wage.message });
  const cents = Math.round(Number(wage.value) * 100);
  await inTx(async (tx) => {
    const [klass] = await tx
      .select()
      .from(laborClasses)
      .where(
        and(
          eq(laborClasses.orgId, ctx.orgId),
          eq(laborClasses.id, input.classId),
          isNull(laborClasses.deletedAt),
        ),
      )
      .for('update');
    if (!klass) throw notFound('That labor class');
    await tx
      .update(laborClasses)
      .set({ wageCents: cents })
      .where(and(eq(laborClasses.orgId, ctx.orgId), eq(laborClasses.id, klass.id)));
    await tx
      .insert(settings)
      .values({ orgId: ctx.orgId, planTempClassId: klass.id })
      .onConflictDoUpdate({
        target: settings.orgId,
        set: { planTempClassId: klass.id, updatedAt: new Date() },
      });
    await logActivity(tx, ctx, {
      verb: 'plan.temp_rate_set',
      entityType: 'labor_class',
      entityId: klass.id,
      before: { wageCents: klass.wageCents },
      after: { wageCents: cents, planTempClass: true },
    });
  });
});

/** What the temp rate is now, for the settings dialog (pay readers only). */
export const readTempRate = scoped(async function readTempRate(ctx: DomainContext): Promise<TempRate | null> {
  await requireCrew(ctx, 'pay:read');
  return tempRate(db, ctx.orgId);
});

/* Writing: new work coming (signals) ------------------------------------------------------------- */

export interface SignalInput {
  readonly id?: string | null;
  readonly title: string;
  readonly startDate: string;
  readonly peoplePerDay?: string | number | null;
  readonly siteId?: string | null;
  readonly note?: string | null;
  readonly version?: number | null;
}

export const saveSignal = scoped(async function saveSignal(
  ctx: DomainContext,
  input: SignalInput,
  options: { readonly source?: string; readonly sourceRef?: string | null; readonly isSample?: boolean } = {},
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'plan:manage');
  const siteId = input.siteId || null;
  if (siteId) requireSiteScope(access, siteId);
  const fields: Record<string, string> = {};
  const title = cleanText(input.title);
  if (!title || title.length > 160) fields.title = 'Name the new work, like "Acme holiday kits".';
  if (!isRealDate(input.startDate)) fields.startDate = 'Use a date like 2027-01-04.';
  const text =
    input.peoplePerDay === null || input.peoplePerDay === undefined ? '' : String(input.peoplePerDay).trim();
  const people = text === '' ? null : readDecimal(text, { places: 2, min: 0, max: 9999 });
  if (people && !people.ok) fields.peoplePerDay = people.message;
  const note = cleanText(input.note ?? null);
  if (note && note.length > 500) fields.note = 'Keep the note under 500 letters.';
  if (Object.keys(fields).length > 0) throw invalid('Some fields need another look.', fields);
  const perDay = people ? (people as { value: string }).value : null;
  const sources = input.id ? await planWrites(ctx.orgId) : null;
  return inTx(async (tx) => {
    if (siteId) await loadSite(tx, ctx.orgId, siteId);
    if (input.id) {
      if (!isUuid(input.id) || !sources) throw notFound('That new work');
      const [current] = await tx
        .select()
        .from(planSignals)
        .where(
          and(
            eq(planSignals.orgId, ctx.orgId),
            eq(planSignals.id, input.id),
            isNull(planSignals.deletedAt),
            sources.signals,
          ),
        )
        .for('update');
      if (!current) throw notFound('That new work');
      if (current.siteId) requireSiteScope(access, current.siteId);
      assertVersion(current.version, input.version);
      // A won deal from CRM keeps its title and start date; only the people per day, the site and the note are typed here.
      const fromCrm = current.crmDealItemId !== null;
      await tx
        .update(planSignals)
        .set({
          title: fromCrm ? current.title : title!,
          startDate: fromCrm ? current.startDate : input.startDate,
          peoplePerDay: perDay,
          siteId,
          note,
          updatedBy: actor(ctx),
          updatedAt: new Date(),
          version: sql`${planSignals.version} + 1`,
        })
        .where(and(eq(planSignals.orgId, ctx.orgId), eq(planSignals.id, current.id)));
      await logActivity(tx, ctx, {
        verb: 'plan.signal_changed',
        entityType: 'plan_signal',
        entityId: current.id,
        before: { title: current.title, startDate: current.startDate, peoplePerDay: current.peoplePerDay },
        after: { title, startDate: input.startDate, peoplePerDay: perDay },
      });
      return { id: current.id };
    }
    const [made] = await tx
      .insert(planSignals)
      .values({
        orgId: ctx.orgId,
        title: title!,
        startDate: input.startDate,
        peoplePerDay: perDay,
        siteId,
        note,
        source: options.source ?? 'manual',
        sourceRef: options.sourceRef ?? null,
        isSample: options.isSample ?? false,
        createdBy: actor(ctx),
        updatedBy: actor(ctx),
      })
      .returning({ id: planSignals.id });
    await logActivity(tx, ctx, {
      verb: 'plan.signal_added',
      entityType: 'plan_signal',
      entityId: made!.id,
      after: { title, startDate: input.startDate, peoplePerDay: perDay },
    });
    return { id: made!.id };
  });
});

export const removeSignal = scoped(async function removeSignal(
  ctx: DomainContext,
  signalId: string,
): Promise<void> {
  const access = await requireCrew(ctx, 'plan:manage');
  if (!isUuid(signalId)) throw notFound('That new work');
  const sources = await planWrites(ctx.orgId);
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(planSignals)
      .where(
        and(
          eq(planSignals.orgId, ctx.orgId),
          eq(planSignals.id, signalId),
          isNull(planSignals.deletedAt),
          sources.signals,
        ),
      )
      .for('update');
    if (!current) throw notFound('That new work');
    if (current.siteId) requireSiteScope(access, current.siteId);
    await tx
      .update(planSignals)
      .set({ deletedAt: new Date(), updatedBy: actor(ctx), updatedAt: new Date() })
      .where(and(eq(planSignals.orgId, ctx.orgId), eq(planSignals.id, signalId)));
    await logActivity(tx, ctx, {
      verb: 'plan.signal_removed',
      entityType: 'plan_signal',
      entityId: signalId,
      before: { title: current.title, startDate: current.startDate },
    });
  });
});

/* Fill the gap ----------------------------------------------------------------------------------- */

export interface FillGapInput {
  readonly siteId: string;
  readonly workDate: string;
  readonly slots: number;
  /** The template whose shift gets the open slots; the site's default when left out. */
  readonly templateId?: string | null;
}

/**
 * "Fill the gap" (SPEC 6.1): adds `slots` open slots on the day. When a live shift of the template is already
 * on that day the slots go on it (so the grid shows "8 of 11, 3 open"); otherwise a new shift from the
 * template is made with that many slots. People are picked on the schedule afterwards.
 */
export const fillGap = scoped(async function fillGap(
  ctx: DomainContext,
  input: FillGapInput,
): Promise<{ readonly shiftId: string; readonly added: number; readonly made: boolean }> {
  if (!Number.isInteger(input.slots) || input.slots < 1 || input.slots > 200)
    throw invalid('Use 1 to 200 open slots.', { slots: 'Use 1 to 200 open slots.' });
  if (!isRealDate(input.workDate)) throw invalid('Pick a day.', { workDate: 'Use a date like 2026-12-08.' });
  const site = await loadSite(db, ctx.orgId, input.siteId);
  const templateId = input.templateId || site.defaultTemplateId;
  if (!templateId)
    throw invalid('Pick the shift to add open slots to. This site has no default shift yet.', {
      templateId: 'Pick a shift.',
    });
  if (input.workDate < todayInZone(site.timezone))
    throw conflict('That day is over. Fill the gap on today or a later day.');
  const [shift] = await db
    .select({ id: shifts.id, version: shifts.version, headcount: shifts.headcount })
    .from(shifts)
    .where(
      and(
        eq(shifts.orgId, ctx.orgId),
        eq(shifts.siteId, site.id),
        eq(shifts.workDate, input.workDate),
        eq(shifts.templateId, templateId),
        eq(shifts.status, 'active'),
        isNull(shifts.deletedAt),
      ),
    )
    .orderBy(desc(shifts.headcount))
    .limit(1);
  if (shift) {
    if (shift.headcount + input.slots > 200)
      throw invalid('A shift can have at most 200 people. Add a second shift for the rest.', {
        slots: 'Use fewer open slots.',
      });
    await updateShift(ctx, shift.id, shift.version, { headcount: shift.headcount + input.slots });
    return { shiftId: shift.id, added: input.slots, made: false };
  }
  const made = await createShift(ctx, {
    siteId: site.id,
    workDate: input.workDate,
    templateId,
    headcount: input.slots,
  });
  return { shiftId: made.id, added: input.slots, made: true };
});

/** The words a reader sees for the gap of one day, for notices and the palette. */
export function gapSentence(day: Pick<PlanDayDto, 'date' | 'calc'>): string {
  if (day.calc.gap === null) return `${hours100Text(day.calc.hoursNeeded100)} hours needed`;
  return day.calc.gap > 0
    ? `${day.calc.gap} ${day.calc.gap === 1 ? 'person' : 'people'} short`
    : day.calc.gap < 0
      ? `${-day.calc.gap} extra`
      : 'right on plan';
}

export { PLAN_ACTIVITIES };

/* Export ----------------------------------------------------------------------------------------- */

/** GET /api/v1/export/plan_inputs.csv: plan inputs in the import template columns (SPEC 7), so they round trip. */
export const exportPlanInputsCsv = scoped(async function exportPlanInputsCsv(
  ctx: DomainContext,
  filters: {
    readonly siteId?: string | null;
    readonly from?: string | null;
    readonly to?: string | null;
  } = {},
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const access = await requireCrew(ctx, 'export:run');
  const from = filters.from && isRealDate(filters.from) ? filters.from : null;
  const to = filters.to && isRealDate(filters.to) ? filters.to : null;
  const rows = await db
    .select({ input: planInputs, siteCode: sites.code })
    .from(planInputs)
    .innerJoin(sites, and(eq(sites.orgId, planInputs.orgId), eq(sites.id, planInputs.siteId)))
    .where(
      and(
        eq(planInputs.orgId, ctx.orgId),
        (await planSources(ctx.orgId, 'read')).inputs,
        isNull(planInputs.deletedAt),
        filters.siteId && isUuid(filters.siteId) ? eq(planInputs.siteId, filters.siteId) : undefined,
        from ? gte(planInputs.workDate, from) : undefined,
        to ? lte(planInputs.workDate, to) : undefined,
      ),
    )
    .orderBy(asc(planInputs.workDate), asc(sites.code), asc(planInputs.label));
  const csv = toCsv(
    PLAN_INPUT_COLUMNS.map((column) => column.key),
    rows
      .filter((row) => siteInScope(access, row.input.siteId))
      .map(({ input, siteCode }) => [
        input.id,
        input.workDate,
        siteCode,
        input.label,
        input.activity,
        fromScaled(toScaled(input.units, 3), 3).replace(/\.?0+$/, ''),
        input.unitsPerLaborHour === null ? '' : String(Number(input.unitsPerLaborHour)),
        String(Number(input.setupHours)),
      ]),
  );
  const today = todayInZone('UTC');
  return { fileName: exportFileName('plan_inputs', ctx.orgSlug, from ?? today, to ?? today), csv };
});
