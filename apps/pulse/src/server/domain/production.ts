/**
 * Daily production entries (SPEC 5.3): the Log work grid and the Work log of a job.
 * One row per job, day, shift and labor class. Every save stamps the row (rate, labor cost,
 * revenue, standard material), spreads time not on a job for the touched pool and rebuilds the
 * job's numbers, all in one transaction. Deletes are soft and can be restored (undo).
 */
import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { clients, dayReviews, jobLinks, jobStats, jobs, productionEntries } from '@/server/db/schema';
import { pickableTasks, tasksOfProjects } from '@/server/integrations/projects';
import { buildBillsToJob, readBuilds } from '@/server/integrations/programs';
import { conflict, DomainError, forbidden, invalid, notFound } from '@/server/errors';
import { SUPERVISOR_EDIT_DAYS, type JobStatusValue, type StreamSource } from '@/lib/constants';
import { canPulse } from '@/lib/permissions';
import { addDays } from '@/lib/profit';
import type {
  LogGridDTO,
  LogGridRowDTO,
  LogGridTaskDTO,
  PreviousCrewDTO,
  ProductionEntryDTO,
  SaveProductionResult,
} from '@/lib/types';
import {
  assertEntryDate,
  assertVersion,
  cleanText,
  defined,
  diff,
  inTx,
  iso,
  isoRequired,
  isUuid,
  moneyOut,
  monthStart,
  rows,
  todayInZone,
  type DomainContext,
} from './_shared';
import { isTypedSource } from '@/lib/entry-dates';
import { requirePulse, type PulseAccess } from './access';
import { logActivity } from './activity';
import { getSiteRow, resolveSite } from './catalog';
import { getJobRow, type JobRow } from './jobs';
import { assertReadableRefs } from './deleted';
import {
  assertOpen,
  closedMonths,
  finishWrite,
  newTouched,
  restampFixedJob,
  restampProduction,
  touchDay,
  type Touched,
} from './recalc';
import { toDayReviewDTO } from './reviews';
import { listIndirect, listPaidHours } from './time';
import { loadSettings } from './settings';
import { crewJobSuggestions, holdsCrewJobLabor } from './sync-crew';
import {
  buildLineReadOnly,
  isBuildRef,
  isProgramRef,
  jobFeed,
  prepLineReadOnly,
  programLineOrigin,
  programMirrorsByJob,
  feedOf,
  unitsSourceRefusal,
} from './program-feed';
import {
  DAY_TOTAL_EXTRAS,
  lineExtrasRefusal,
  raisedDayTotals,
  raisedLineExtras,
  type LineExtraField,
} from '@/lib/line-extras';

type EntryRow = typeof productionEntries.$inferSelect;
type Access = Pick<PulseAccess, 'seesMoney'>;

export function toProductionDTO(
  row: EntryRow,
  job: { number: string; name: string },
  access: Access,
  closed: ReadonlySet<string>,
): ProductionEntryDTO {
  const money = access.seesMoney;
  return {
    id: row.id,
    siteId: row.siteId,
    jobId: row.jobId,
    jobNumber: job.number,
    jobName: job.name,
    workDate: row.workDate,
    shift: row.shift,
    laborClassId: row.laborClassId,
    unitsGood: row.unitsGood,
    unitsScrap: row.unitsScrap,
    unitsRework: row.unitsRework,
    headcount: row.headcount,
    hours: row.hours,
    overtimeHours: row.overtimeHours,
    setupHours: row.setupHours,
    hoursConfirmed: row.hoursConfirmed,
    note: row.note,
    pmTaskId: row.pmTaskId,
    taskUnits: row.taskUnits,
    rateCents: moneyOut(money, row.rateCents),
    overtimeRateCents: moneyOut(money, row.overtimeRateCents),
    laborCostCents: moneyOut(money, row.laborCostCents),
    sharedCents: moneyOut(money, row.sharedCents),
    baseRevenueCents: moneyOut(money, row.baseRevenueCents),
    stdMaterialCents: moneyOut(money, row.stdMaterialCents),
    stdScrapCents: moneyOut(money, row.stdScrapCents),
    needsRate: row.needsRate,
    enteredBy: row.enteredBy,
    source: row.source as StreamSource,
    sourceRef: row.sourceRef,
    isSample: row.isSample,
    version: row.version,
    createdBy: row.createdBy,
    createdAt: isoRequired(row.createdAt),
    updatedAt: isoRequired(row.updatedAt),
    deletedAt: iso(row.deletedAt),
    locked: closed.has(monthStart(row.workDate)),
    moneyHidden: !money,
    fromProjects: programLineOrigin(row.sourceRef, row.meta as Record<string, unknown> | null),
  };
}

/**
 * Who may change a day (SPEC section 3). Managers and up: any open day. Supervisors: the last
 * 7 days at the site, and only while the day is not marked complete.
 */
export const assertCanLogDay = scoped(async function assertCanLogDay(
  executor: Executor,
  ctx: DomainContext,
  access: Pick<PulseAccess, 'role'>,
  siteId: string,
  timezone: string,
  date: string,
): Promise<void> {
  if (canPulse(access.role, 'production:edit_any')) return;
  const reason = await dayLockReason(executor, ctx, access, siteId, timezone, date);
  if (reason) throw forbidden(reason);
}, 1);

/** The reason this reader may not change the day, or null when they may. */
export const dayLockReason = scoped(async function dayLockReason(
  executor: Executor,
  ctx: DomainContext,
  access: Pick<PulseAccess, 'role'>,
  siteId: string,
  timezone: string,
  date: string,
): Promise<string | null> {
  if (!canPulse(access.role, 'production:log'))
    return 'Your Pulse role cannot log work. Ask an admin of your workspace if you need it.';
  if (canPulse(access.role, 'production:edit_any')) return null;
  const today = todayInZone(timezone);
  if (date > today) return FUTURE_DAY;
  if (date < addDays(today, -SUPERVISOR_EDIT_DAYS))
    return `You can change the last ${SUPERVISOR_EDIT_DAYS} days. Ask a manager to fix an older day.`;
  const [review] = await executor
    .select({ status: dayReviews.status })
    .from(dayReviews)
    .where(
      and(eq(dayReviews.orgId, ctx.orgId), eq(dayReviews.siteId, siteId), eq(dayReviews.workDate, date)),
    );
  if (review && review.status !== 'sent_back')
    return 'This day is marked complete. Ask a manager to send it back if it needs a fix.';
  return null;
}, 1);

export interface ProductionInput {
  /** Edit this row. Without it the row is matched on job, day, shift and labor class, else created. */
  id?: string | null;
  jobId: string;
  workDate: string;
  shift?: string | null;
  laborClassId?: string | null;
  unitsGood?: string;
  unitsScrap?: string;
  unitsRework?: string;
  /** People. */
  headcount?: string | null;
  /** Total labor hours (people times hours each). */
  hours?: string;
  overtimeHours?: string;
  setupHours?: string;
  hoursConfirmed?: boolean;
  note?: string | null;
  /**
   * The Projects task the hours were for (0014). It must belong to a project linked to the job.
   * Part of the line key: a day can hold one line per labor class and task.
   */
  pmTaskId?: string | null;
  /** Optional count of the task's output. Never part of the job's units, progress, revenue or pace. */
  taskUnits?: string | null;
  /** The version the editor read (autosave). A mismatch is a CONFLICT. */
  version?: number | null;
  source?: StreamSource;
  sourceRef?: string | null;
  isSample?: boolean;
  importBatchId?: string | null;
}

export interface SaveOptions {
  /**
   * A save a person makes from a screen (PUT /api/v1/log/rows, the bulk save action): changing a
   * row that already exists needs the version the editor read. A missing or old version is a
   * CONFLICT, never an overwrite.
   */
  readonly requireVersion?: boolean;
  /**
   * The ids of the lines of that job and day the editor has on screen (PUT /api/v1/log/rows, the
   * Log work grid). When set, a new line is refused if the day holds a line the editor did not
   * see: a day is never added to behind someone's back, the same rule as the day form. The grid
   * still saves line by line, and a second labor class it adds to a day it shows is fine.
   */
  readonly knownDayIds?: readonly string[];
  /**
   * The day save already checked these extras as day totals (F-27): the day form moves Scrap and
   * Rework onto the first line, so a line may hold more than it did while the day holds no more.
   */
  readonly dayTotalsChecked?: readonly LineExtraField[];
}

const STALE_ROW = 'Someone else changed this row. Here is the new one.';
/** A new grid line on a day that gained work the editor did not see (PUT /api/v1/log/rows answers 409). */
export const DAY_CHANGED =
  'Someone else added work to this job on this day. Check the day, then save this line again.';
export const FUTURE_DAY = 'Work cannot be dated after today. Pick today or an earlier day.';
const ZERO_PEOPLE = 'Hours need people. Type how many people worked, or leave People empty.';
const SAME_LINE_TWICE =
  'This labor class and task are already on this day. Put their people and hours on one line.';
export const TASK_NOT_ON_JOB = 'That task is not in a project linked to this job. Pick a task from the list.';
const TASK_UNITS_NEED_TASK = 'Task units need a task. Pick the task, or leave Task units empty.';

/**
 * Work that was done cannot be dated after today at the site (SPEC 5.3), nor more than 10 years
 * back (`@/lib/entry-dates`, the rule every typed entry shares). Every typed write path ends here:
 * the day form, the log grid, the bulk page and the API. Imports mark the row instead.
 */
export function assertNotFutureDay(
  timezone: string,
  workDate: string,
  field = 'workDate',
  before?: string | null,
): void {
  assertEntryDate('work', timezone, workDate, { field, before });
}

/** One row per job, day, shift, labor type and task: the key two lines of one save may not share. */
const lineKey = (
  jobId: string,
  workDate: string,
  shift: string,
  laborClassId: string | null,
  pmTaskId: string | null,
): string => `${jobId}|${workDate}|${shift}|${laborClassId ?? ''}|${pmTaskId ?? ''}`;

/** The Projects projects linked to a job (`pm_project` links). */
export const linkedProjectIds = scoped(async function linkedProjectIds(
  executor: Executor,
  ctx: DomainContext,
  jobId: string,
  types: readonly ('pm_project' | 'pm_program')[] = ['pm_project'],
): Promise<string[]> {
  const found = await executor
    .select({ targetId: jobLinks.targetId })
    .from(jobLinks)
    .where(
      and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.jobId, jobId), inArray(jobLinks.targetType, [...types])),
    );
  return found.map((row) => row.targetId);
}, 1);

/**
 * Refuses a task that is not on the job. A build (a `kind='build'` task of Projects Programs)
 * passes when it, or its program, bills to this job. Any other task must be in a project or
 * program linked to the job. Deleted tasks are refused for new picks.
 */
async function assertTaskOnJob(
  executor: Executor,
  ctx: DomainContext,
  jobId: string,
  pmTaskId: string,
  field: string,
): Promise<void> {
  if (!isUuid(pmTaskId)) throw invalid(TASK_NOT_ON_JOB, { [field]: TASK_NOT_ON_JOB });
  const build = (await readBuilds(ctx, [pmTaskId])).get(pmTaskId);
  if (build) {
    if (!build.deleted && (await buildBillsToJob(ctx, build, jobId))) return;
    throw invalid(TASK_NOT_ON_JOB, { [field]: TASK_NOT_ON_JOB });
  }
  const projectIds = await linkedProjectIds(executor, ctx, jobId, ['pm_project', 'pm_program']);
  const tasks = projectIds.length > 0 ? await tasksOfProjects(ctx, projectIds, [], { include: 'all' }) : [];
  if (!tasks.some((task) => task.id === pmTaskId))
    throw invalid(TASK_NOT_ON_JOB, { [field]: TASK_NOT_ON_JOB });
}

/** Fields of a line copied from Projects that only Projects may change. */
const PROGRAM_LINE_FIELDS = [
  'jobId',
  'workDate',
  'shift',
  'laborClassId',
  'unitsGood',
  'unitsScrap',
  'unitsRework',
  'headcount',
  'hours',
  'overtimeHours',
  'setupHours',
  'pmTaskId',
] as const;

/** The words for a line the program sync owns. */
function programLineRefusal(row: EntryRow): string {
  const meta = (row.meta ?? {}) as Record<string, unknown>;
  if (isBuildRef(row.sourceRef))
    return buildLineReadOnly(typeof meta.buildKey === 'string' ? meta.buildKey : null);
  return prepLineReadOnly(typeof meta.programKey === 'string' ? meta.programKey : null);
}

/** The program sync writes its own lines (SQL in sync-programs.ts); a person never does. */
const isProgramSync = (ctx: DomainContext, source: string | null | undefined): boolean =>
  ctx.actorKind === 'integration' && source === 'projects';
/** The warehouse sync writing what shipped (`wms:shipped:` rows). */
const isWarehouseSync = (ctx: DomainContext, source: string | null | undefined): boolean =>
  ctx.actorKind === 'integration' && source === 'wms';

const num = (value: string | null | undefined): number => Number(value ?? 0);

function checkHours(hours: string, overtime: string, setup: string): void {
  if (num(overtime) > num(hours))
    throw invalid('Overtime hours cannot be more than the labor hours.', {
      overtimeHours: 'More than the labor hours.',
    });
  if (num(setup) > num(hours))
    throw invalid('Setup hours cannot be more than the labor hours.', {
      setupHours: 'More than the labor hours.',
    });
}

/** Fields a person changed on a synced row are remembered, so the next sync does not overwrite them. */
function lockedFields(row: EntryRow, changed: readonly string[]): Record<string, unknown> {
  if (row.source === 'manual' || row.source === 'csv' || row.source === 'sample') return row.meta ?? {};
  const prior = Array.isArray((row.meta ?? {}).locked_fields)
    ? ((row.meta ?? {}).locked_fields as string[])
    : [];
  return { ...(row.meta ?? {}), locked_fields: [...new Set([...prior, ...changed])] };
}

interface Saved {
  row: EntryRow;
  job: JobRow;
  created: boolean;
}

/** Writes one entry inside `tx` and records what it touched. Stamps and rollups run in `finishProduction`. */
async function writeEntry(
  tx: Executor,
  ctx: DomainContext,
  access: PulseAccess,
  input: ProductionInput,
  touched: Touched,
  fixedJobs: Set<string>,
  ids: string[],
  options: SaveOptions = {},
  seen?: Map<string, number>,
  index = 0,
): Promise<Saved> {
  const at = (field: string): string => (seen ? `entries.${index}.${field}` : field);
  let existing: EntryRow | undefined;
  // Rows are read FOR UPDATE: a second save of the same row waits here, then sees the new version.
  if (input.id) {
    [existing] = isUuid(input.id)
      ? await tx
          .select()
          .from(productionEntries)
          .where(
            and(
              eq(productionEntries.orgId, ctx.orgId),
              eq(productionEntries.id, input.id),
              isNull(productionEntries.deletedAt),
            ),
          )
          .for('update')
      : [];
    if (!existing) throw notFound('That entry');
  }
  const job = await getJobRow(ctx, input.jobId ?? existing?.jobId ?? '', tx);
  if (job.status === 'cancelled')
    throw conflict('This job is cancelled. Reopen it before you log work on it.');
  const site = await getSiteRow(ctx, job.siteId, tx);
  const shift = cleanText(input.shift) ?? existing?.shift ?? 'day';
  const laborClassId =
    input.laborClassId === undefined ? (existing?.laborClassId ?? null) : input.laborClassId;
  const pmTaskId = input.pmTaskId === undefined ? (existing?.pmTaskId ?? null) : input.pmTaskId || null;
  if (!existing) {
    [existing] = await tx
      .select()
      .from(productionEntries)
      .where(
        and(
          eq(productionEntries.orgId, ctx.orgId),
          eq(productionEntries.jobId, job.id),
          eq(productionEntries.workDate, input.workDate),
          eq(productionEntries.shift, shift),
          laborClassId
            ? eq(productionEntries.laborClassId, laborClassId)
            : isNull(productionEntries.laborClassId),
          pmTaskId ? eq(productionEntries.pmTaskId, pmTaskId) : isNull(productionEntries.pmTaskId),
          isNull(productionEntries.deletedAt),
        ),
      )
      .for('update');
  }
  if (seen) {
    // Two lines of one save for the same job, day, shift and labor type would land on one row and
    // the first line's hours would be lost. Refuse, and say which line.
    const key = existing
      ? `id:${existing.id}`
      : lineKey(job.id, input.workDate, shift, laborClassId, pmTaskId);
    const target = lineKey(job.id, input.workDate, shift, laborClassId, pmTaskId);
    if (seen.has(key) || seen.has(target))
      throw invalid(`Line ${index + 1}: ${SAME_LINE_TWICE}`, { [at('laborClassId')]: SAME_LINE_TWICE });
    seen.set(key, index);
    seen.set(target, index);
  }
  // Rows copied from the warehouse, Projects or the time clock keep their dates (isTypedSource).
  if (isTypedSource(input.source ?? existing?.source ?? 'manual'))
    assertNotFutureDay(site.timezone, input.workDate, at('workDate'), existing?.workDate);
  await assertCanLogDay(tx, ctx, access, site.id, site.timezone, input.workDate);
  if (existing && existing.workDate !== input.workDate)
    await assertCanLogDay(tx, ctx, access, site.id, site.timezone, existing.workDate);
  await assertOpen(tx, ctx.orgId, [input.workDate, existing?.workDate]);
  if (existing && options.requireVersion && (input.version === null || input.version === undefined))
    throw conflict(STALE_ROW);
  if (existing) assertVersion(existing.version, input.version);
  const hours = input.hours ?? existing?.hours ?? '0';
  const overtimeHours = input.overtimeHours ?? existing?.overtimeHours ?? '0';
  const setupHours = input.setupHours ?? existing?.setupHours ?? '0';
  checkHours(hours, overtimeHours, setupHours);
  // A task picked now (or moved to another job) must be on that job. A row that keeps the task it had keeps it.
  if (pmTaskId && (pmTaskId !== existing?.pmTaskId || job.id !== existing?.jobId))
    await assertTaskOnJob(tx, ctx, job.id, pmTaskId, at('pmTaskId'));
  const taskUnits =
    input.taskUnits === undefined ? (existing?.taskUnits ?? null) : cleanText(input.taskUnits);
  if (taskUnits !== null && (!Number.isFinite(Number(taskUnits)) || Number(taskUnits) < 0))
    throw invalid('Task units must be 0 or more.', { [at('taskUnits')]: 'Type 0 or more.' });
  if (taskUnits !== null && !pmTaskId)
    throw invalid(TASK_UNITS_NEED_TASK, { [at('taskUnits')]: TASK_UNITS_NEED_TASK });
  const people = input.headcount === undefined ? (existing?.headcount ?? null) : input.headcount;
  // "0 people" with hours is a typing slip that still costs money. Old rows can be edited on other fields.
  const wasZeroPeople = Boolean(
    existing &&
    existing.headcount !== null &&
    num(existing.headcount) === 0 &&
    num(existing.hours) === num(hours),
  );
  if (people !== null && num(people) === 0 && num(hours) > 0 && !wasZeroPeople)
    throw invalid(ZERO_PEOPLE, { [at('headcount')]: 'Type how many people worked.' });
  const values = {
    jobId: job.id,
    siteId: site.id,
    workDate: input.workDate,
    shift,
    laborClassId,
    unitsGood: input.unitsGood ?? existing?.unitsGood ?? '0',
    unitsScrap: input.unitsScrap ?? existing?.unitsScrap ?? '0',
    unitsRework: input.unitsRework ?? existing?.unitsRework ?? '0',
    headcount: people,
    hours,
    overtimeHours,
    setupHours,
    hoursConfirmed: input.hoursConfirmed ?? (existing ? existing.hoursConfirmed || num(hours) > 0 : true),
    note: input.note === undefined ? (existing?.note ?? null) : cleanText(input.note),
    pmTaskId,
    taskUnits,
  };
  // Jobs fed by Projects builds: build lines are read only, and typed lines carry hours and crew only.
  // The warehouse sync books what shipped on a fed job that takes the warehouse bill (F-27).
  if (
    !isProgramSync(ctx, input.source ?? existing?.source) &&
    !isWarehouseSync(ctx, input.source ?? existing?.source)
  ) {
    if (existing && isProgramRef(existing.sourceRef)) {
      const before = existing as unknown as Record<string, unknown>;
      const after = values as unknown as Record<string, unknown>;
      if (
        PROGRAM_LINE_FIELDS.some(
          (field) =>
            String(before[field] ?? '') !== String(after[field] ?? '') &&
            !(
              Number.isFinite(Number(before[field])) &&
              Number(before[field]) === Number(after[field]) &&
              before[field] !== null &&
              after[field] !== null
            ),
        )
      )
        throw conflict(programLineRefusal(existing));
    } else {
      const typesUnits =
        num(values.unitsGood) > 0 &&
        (!existing || num(existing.unitsGood) !== num(values.unitsGood) || existing.jobId !== job.id);
      // Scrap, Rework and Overtime: a new or higher value on a fed job is refused, a saved one stays (F-27).
      const raised = raisedLineExtras(values, existing && existing.jobId === job.id ? existing : null).filter(
        (field) => !options.dayTotalsChecked?.includes(field),
      );
      if (typesUnits || raised.length > 0) {
        const { fed } = await jobFeed(tx, ctx, job.id);
        const refused = typesUnits ? unitsSourceRefusal(fed, job.revenueSource) : null;
        if (refused) throw invalid(refused, { [at('unitsGood')]: refused });
        if (fed && raised.length > 0) {
          const message = lineExtrasRefusal(raised);
          throw invalid(message, Object.fromEntries(raised.map((field) => [at(field), message])));
        }
      }
    }
  }
  let row: EntryRow;
  let created = false;
  if (existing) {
    const change = diff(existing as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (!change) return { row: existing, job, created: false };
    [row] = (await tx
      .update(productionEntries)
      .set({
        ...values,
        meta: lockedFields(existing, Object.keys(change.after)),
        version: sql`version + 1`,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(eq(productionEntries.id, existing.id), eq(productionEntries.version, existing.version)))
      .returning()) as [EntryRow];
    if (!row) throw conflict(STALE_ROW);
    await logActivity(tx, ctx, {
      verb: 'production.edited',
      entityType: 'production',
      entityId: row.id,
      jobId: job.id,
      clientId: job.clientId,
      ...change,
      meta: { workDate: row.workDate },
    });
    touchDay(touched, existing.siteId, existing.workDate);
    if (existing.jobId !== job.id) touched.jobIds.add(existing.jobId);
  } else {
    created = true;
    [row] = (await tx
      .insert(productionEntries)
      .values({
        orgId: ctx.orgId,
        ...values,
        enteredBy: ctx.actorKind === 'user' ? ctx.userId : null,
        source: input.source ?? 'manual',
        sourceRef: input.sourceRef ?? null,
        isSample: Boolean(input.isSample),
        importBatchId: input.importBatchId ?? null,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .returning()) as [EntryRow];
    await logActivity(tx, ctx, {
      verb: 'production.logged',
      entityType: 'production',
      entityId: row.id,
      jobId: job.id,
      clientId: job.clientId,
      after: defined({
        workDate: row.workDate,
        shift: row.shift,
        laborClassId: row.laborClassId,
        unitsGood: row.unitsGood,
        unitsScrap: row.unitsScrap,
        headcount: row.headcount,
        hours: row.hours,
        overtimeHours: row.overtimeHours,
        setupHours: row.setupHours,
        pmTaskId: row.pmTaskId,
        taskUnits: row.taskUnits,
      }),
    });
  }
  touched.jobIds.add(job.id);
  touchDay(touched, row.siteId, row.workDate);
  if (job.pricingModel === 'fixed') fixedJobs.add(job.id);
  ids.push(row.id);
  return { row, job, created };
}

/** Stamps the written rows, restamps fixed price jobs, then runs the shared tail of every write. */
/**
 * Work has started: a planned job becomes active with its first logged entry, so it shows on the
 * day sheet from then on and gets a risk status. Logged in the activity feed like any stage change.
 */
async function startPlannedJobs(
  tx: Executor,
  ctx: DomainContext,
  jobIds: ReadonlySet<string>,
): Promise<void> {
  if (jobIds.size === 0) return;
  const started = await tx
    .update(jobs)
    .set({
      status: 'active',
      activatedAt: sql`COALESCE(${jobs.activatedAt}, now())`,
      version: sql`version + 1`,
      updatedBy: ctx.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(jobs.orgId, ctx.orgId),
        inArray(jobs.id, [...jobIds]),
        eq(jobs.status, 'planned'),
        isNull(jobs.deletedAt),
        sql`EXISTS (SELECT 1 FROM pulse.production_entries e WHERE e.job_id = ${jobs.id} AND e.deleted_at IS NULL)`,
      ),
    )
    .returning({ id: jobs.id, clientId: jobs.clientId });
  for (const job of started) {
    await logActivity(tx, ctx, {
      verb: 'job.status_changed',
      entityType: 'job',
      entityId: job.id,
      jobId: job.id,
      clientId: job.clientId,
      field: 'status',
      before: { status: 'planned' },
      after: { status: 'active', reason: 'first work logged' },
    });
  }
}

async function finishProduction(
  tx: Executor,
  ctx: DomainContext,
  ids: readonly string[],
  fixedJobs: ReadonlySet<string>,
  touched: Touched,
): Promise<void> {
  if (ids.length > 0) await startPlannedJobs(tx, ctx, touched.jobIds);
  if (ids.length > 0)
    await restampProduction(
      tx,
      ctx.orgId,
      sql`src.id = ANY(${sql`ARRAY[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::uuid[]`})`,
    );
  for (const jobId of fixedJobs) await restampFixedJob(tx, ctx, jobId);
  await finishWrite(tx, ctx, touched);
}

async function reload(
  tx: Executor,
  ctx: DomainContext,
  id: string,
  access: Access,
): Promise<ProductionEntryDTO> {
  const [found] = await tx
    .select({ row: productionEntries, number: jobs.number, name: jobs.name })
    .from(productionEntries)
    .innerJoin(jobs, eq(jobs.id, productionEntries.jobId))
    .where(and(eq(productionEntries.orgId, ctx.orgId), eq(productionEntries.id, id)));
  if (!found) throw notFound('That entry');
  return toProductionDTO(found.row, found, access, await closedMonths(tx, ctx.orgId));
}

/**
 * A new line from an editor that shows the day (the Log work grid) must have seen every line the
 * job already has that day at its site. It takes the same lock as the day form, so a day the form
 * is making and a line the grid adds cannot cross: whichever comes second is told.
 */
async function assertDaySeen(
  tx: Executor,
  ctx: DomainContext,
  jobId: string | undefined,
  workDate: string,
  known: readonly string[],
): Promise<void> {
  if (!jobId || !isUuid(jobId)) return;
  const job = await getJobRow(ctx, jobId, tx);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pulse:day:${job.id}:${workDate}`}, 0))`,
  );
  const live = await tx
    .select({ id: productionEntries.id })
    .from(productionEntries)
    .where(
      and(
        eq(productionEntries.orgId, ctx.orgId),
        eq(productionEntries.jobId, job.id),
        eq(productionEntries.siteId, job.siteId),
        eq(productionEntries.workDate, workDate),
        isNull(productionEntries.deletedAt),
      ),
    );
  const seen = new Set(known);
  if (live.some((row) => !seen.has(row.id))) throw conflict(DAY_CHANGED);
}

/** Saves one entry (the autosave of one grid row, the Work log form, the kiosk). */
export const saveProductionEntry = scoped(async function saveProductionEntry(
  ctx: DomainContext,
  input: ProductionInput,
  options: SaveOptions = {},
): Promise<SaveProductionResult> {
  const access = await requirePulse(ctx, 'production:log');
  return inTx(async (tx) => {
    const touched = newTouched();
    const fixedJobs = new Set<string>();
    const ids: string[] = [];
    if (options.knownDayIds && !input.id)
      await assertDaySeen(tx, ctx, input.jobId, input.workDate, options.knownDayIds);
    const saved = await writeEntry(tx, ctx, access, input, touched, fixedJobs, ids, options);
    await finishProduction(tx, ctx, ids, fixedJobs, touched);
    return { entry: await reload(tx, ctx, saved.row.id, access), created: saved.created };
  });
});

/** Saves many entries in one transaction (paste from a spreadsheet, "Copy yesterday's crew", imports). All or nothing. */
export const saveProductionBulk = scoped(async function saveProductionBulk(
  ctx: DomainContext,
  inputs: readonly ProductionInput[],
  options: SaveOptions = {},
): Promise<{ entries: ProductionEntryDTO[]; created: number; updated: number }> {
  const access = await requirePulse(ctx, 'production:log');
  if (inputs.length > 5000)
    throw invalid('That is more than 5,000 rows at once. Split the paste, or use Import.');
  return inTx(async (tx) => {
    const touched = newTouched();
    const fixedJobs = new Set<string>();
    const ids: string[] = [];
    let created = 0;
    const saved: string[] = [];
    const seen = new Map<string, number>();
    for (const [index, input] of inputs.entries()) {
      const result = await writeEntry(tx, ctx, access, input, touched, fixedJobs, ids, options, seen, index);
      if (result.created) created += 1;
      saved.push(result.row.id);
    }
    await finishProduction(tx, ctx, ids, fixedJobs, touched);
    const entries = await listByIds(tx, ctx, saved, access);
    return { entries, created, updated: ids.length - created };
  });
});

/** One labor type line of a day of work on a job. */
export interface ProductionDayLine {
  /** A row the editor read. Without it the line is new. */
  id?: string | null;
  laborClassId: string | null;
  /** Kept from the row when left out. New lines go on the day shift. */
  shift?: string | null;
  unitsGood?: string;
  unitsScrap?: string;
  unitsRework?: string;
  headcount?: string | null;
  hours?: string;
  overtimeHours?: string;
  setupHours?: string;
  hoursConfirmed?: boolean;
  note?: string | null;
  /** Kept from the row when left out. */
  pmTaskId?: string | null;
  taskUnits?: string | null;
}

export interface ProductionDayInput {
  jobId: string;
  /** The day the lines are saved on. */
  workDate: string;
  /**
   * `create`: the job must have no work on that day yet. `edit`: replace the day that was read,
   * and `read` must list every row of it with the version the editor saw.
   */
  mode: 'create' | 'edit';
  /** Edit only: the day that was opened. Differs from `workDate` when the day is moved. */
  fromDate?: string | null;
  /** Edit only: every row of the day as the editor read it. */
  read?: readonly { id: string; version: number }[];
  lines: readonly ProductionDayLine[];
}

/** Thrown inside the day save when the day is not what the editor thinks it is. Carries the day as it is now. */
export class DayConflict extends Error {
  constructor(
    readonly reason: 'day_exists' | 'stale',
    readonly workDate: string,
    readonly fresh: ProductionEntryDTO[],
  ) {
    super(reason);
  }
}

export const DAY_EXISTS = 'This day already has work on this job. Open that day to change it.';
export const DAY_STALE = 'Someone else changed this day. Here is the day as it is now.';

export interface SaveProductionDayResult {
  /** The day as it is now. */
  readonly entries: ProductionEntryDTO[];
  readonly created: number;
  readonly updated: number;
  /** Rows that were on the day and are gone now (soft deleted). */
  readonly removed: ProductionEntryDTO[];
}

/** The lines of a day the Work log form owns. Lines from Projects builds and program time are not its to change. */
async function dayRows(
  tx: Executor,
  ctx: DomainContext,
  jobId: string,
  workDate: string,
): Promise<EntryRow[]> {
  const found = await tx
    .select()
    .from(productionEntries)
    .where(
      and(
        eq(productionEntries.orgId, ctx.orgId),
        eq(productionEntries.jobId, jobId),
        eq(productionEntries.workDate, workDate),
        isNull(productionEntries.deletedAt),
      ),
    )
    .orderBy(asc(productionEntries.shift), asc(productionEntries.createdAt))
    .for('update');
  return found.filter((row) => !isProgramRef(row.sourceRef));
}

/**
 * Rows written in one save share one `created_at` (the clock of the transaction), so the database
 * may hand them back in any order. Rows that tie on shift and time follow the order of the lines as
 * they were sent (`ids`). Everything else keeps the order of the query.
 */
function inSentOrder(rows: readonly EntryRow[], ids: readonly string[]): EntryRow[] {
  const sent = new Map(ids.map((id, position) => [id, position]));
  const place = (row: EntryRow) => sent.get(row.id) ?? Number.MAX_SAFE_INTEGER;
  const out: EntryRow[] = [];
  let run: EntryRow[] = [];
  const flush = () => {
    out.push(...run.sort((a, b) => place(a) - place(b)));
    run = [];
  };
  for (const row of rows) {
    const last = run[run.length - 1];
    if (last && (last.shift !== row.shift || last.createdAt.getTime() !== row.createdAt.getTime())) flush();
    run.push(row);
  }
  flush();
  return out;
}

/**
 * Saves a whole day of work on one job (the Work log form): every labor type line, the lines that
 * were taken off, all in one transaction. It never overwrites a day by accident:
 *
 * - `create` is refused when the job already has work that day (`DayConflict` "day_exists").
 * - `edit` is refused when the rows are not the ones the editor read, by id and version
 *   (`DayConflict` "stale").
 *
 * Both carry the day as it is now, so the screen can show it (PUT /api/v1/log/days answers 409).
 * Two saves of one job and day wait on each other, so the second one always sees the first.
 */
export const saveProductionDay = scoped(async function saveProductionDay(
  ctx: DomainContext,
  input: ProductionDayInput,
): Promise<SaveProductionDayResult> {
  const access = await requirePulse(ctx, 'production:log');
  if (input.lines.length === 0)
    throw invalid('Add at least one labor type.', { lines: 'Add at least one labor type.' });
  if (input.lines.length > 50)
    throw invalid('That is more than 50 labor types on one day.', {
      lines: 'Keep a day to 50 labor types or fewer.',
    });
  const fromDate = input.mode === 'edit' ? (input.fromDate ?? input.workDate) : input.workDate;
  {
    return inTx(async (tx) => {
      const job = await getJobRow(ctx, input.jobId, tx);
      // One writer at a time for this job and day (and the day it moves from).
      for (const date of [...new Set([fromDate, input.workDate])].sort())
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pulse:day:${job.id}:${date}`}, 0))`,
        );
      const closed = await closedMonths(tx, ctx.orgId);
      const dto = (list: readonly EntryRow[]): ProductionEntryDTO[] =>
        list.map((row) => toProductionDTO(row, job, access, closed));
      const current = await dayRows(tx, ctx, job.id, fromDate);
      if (input.mode === 'create') {
        if (current.length > 0) throw new DayConflict('day_exists', input.workDate, dto(current));
        if (input.lines.some((line) => line.id))
          throw invalid('A new day cannot change a row that already exists.');
      } else {
        const read = new Map((input.read ?? []).map((item) => [item.id, item.version]));
        const same = current.length === read.size && current.every((row) => read.get(row.id) === row.version);
        if (!same) throw new DayConflict('stale', fromDate, dto(current));
        if (fromDate !== input.workDate) {
          const target = await dayRows(tx, ctx, job.id, input.workDate);
          if (target.length > 0) throw new DayConflict('day_exists', input.workDate, dto(target));
        }
        const known = new Set(current.map((row) => row.id));
        if (input.lines.some((line) => line.id && !known.has(line.id)))
          throw new DayConflict('stale', fromDate, dto(current));
      }
      const touched = newTouched();
      const fixedJobs = new Set<string>();
      const ids: string[] = [];
      const seen = new Map<string, number>();
      const byId = new Map(current.map((row) => [row.id, row]));
      // Scrap and Rework on a fed job (F-27): the form sends them as day totals on the first line,
      // so the day total is checked, not each line. A line that leaves a field out keeps its saved
      // value, and the day as read counts every row the save replaces, removed rows included.
      const saving = input.lines.map((line) => {
        const row = line.id ? byId.get(line.id) : undefined;
        return {
          unitsScrap: line.unitsScrap ?? row?.unitsScrap,
          unitsRework: line.unitsRework ?? row?.unitsRework,
        };
      });
      const dayRaised = raisedDayTotals(saving, current);
      if (dayRaised.length > 0 && (await jobFeed(tx, ctx, job.id)).fed) {
        const message = lineExtrasRefusal(dayRaised);
        throw invalid(message, Object.fromEntries(dayRaised.map((field) => [`entries.0.${field}`, message])));
      }
      let created = 0;
      // Rows taken off the day go first, so a line may take over the labor type of a removed row.
      const kept = new Set(input.lines.map((line) => line.id).filter((id): id is string => Boolean(id)));
      // Lines from Projects builds and program time are not the form's to take off: they stay.
      const gone = current.filter((row) => !kept.has(row.id) && !isProgramRef(row.sourceRef));
      if (gone.length > 0) {
        await assertOpen(
          tx,
          ctx.orgId,
          gone.map((row) => row.workDate),
        );
        for (const row of gone) {
          const site = await getSiteRow(ctx, row.siteId, tx);
          await assertCanLogDay(tx, ctx, access, site.id, site.timezone, row.workDate);
          touched.jobIds.add(row.jobId);
          touchDay(touched, row.siteId, row.workDate);
        }
        if (job.pricingModel === 'fixed') fixedJobs.add(job.id);
        await tx
          .update(productionEntries)
          .set({
            deletedAt: new Date(),
            version: sql`version + 1`,
            updatedBy: ctx.userId,
            updatedAt: new Date(),
          })
          .where(
            inArray(
              productionEntries.id,
              gone.map((row) => row.id),
            ),
          );
        await logActivity(
          tx,
          ctx,
          gone.map((row) => ({
            verb: 'production.deleted',
            entityType: 'production',
            entityId: row.id,
            jobId: row.jobId,
            clientId: job.clientId,
            before: {
              workDate: row.workDate,
              shift: row.shift,
              laborClassId: row.laborClassId,
              unitsGood: row.unitsGood,
              hours: row.hours,
            },
            meta: { workDate: row.workDate, via: 'day_edit' },
          })),
        );
      }
      for (const [index, line] of input.lines.entries()) {
        const row = line.id ? byId.get(line.id) : undefined;
        try {
          const saved = await writeEntry(
            tx,
            ctx,
            access,
            {
              id: row?.id ?? null,
              jobId: job.id,
              workDate: input.workDate,
              shift: line.shift ?? row?.shift ?? 'day',
              laborClassId: line.laborClassId,
              unitsGood: line.unitsGood,
              unitsScrap: line.unitsScrap,
              unitsRework: line.unitsRework,
              headcount: line.headcount,
              hours: line.hours,
              overtimeHours: line.overtimeHours,
              setupHours: line.setupHours,
              hoursConfirmed: line.hoursConfirmed,
              note: line.note,
              pmTaskId: line.pmTaskId,
              taskUnits: line.taskUnits,
              version: row?.version ?? null,
            },
            touched,
            fixedJobs,
            ids,
            { requireVersion: true, dayTotalsChecked: DAY_TOTAL_EXTRAS },
            seen,
            index,
          );
          if (saved.created) created += 1;
        } catch (error) {
          // A labor type that another row of the day holds (another shift aside) hits the unique key.
          if (
            (error as { code?: string; cause?: { code?: string } }).code === '23505' ||
            (error as { cause?: { code?: string } }).cause?.code === '23505'
          )
            throw invalid(`Line ${index + 1}: ${SAME_LINE_TWICE}`, {
              [`entries.${index}.laborClassId`]: SAME_LINE_TWICE,
            });
          // A row found by its key that the editor did not send: the day is not what the editor read.
          if (error instanceof DomainError && error.code === 'CONFLICT' && error.message === STALE_ROW)
            throw new DayConflict('stale', fromDate, dto(await dayRows(tx, ctx, job.id, fromDate)));
          throw error;
        }
      }
      await finishProduction(tx, ctx, ids, fixedJobs, touched);
      // Lines saved in one go share a timestamp, so the day comes back in the order its lines were sent.
      const after = inSentOrder(await dayRows(tx, ctx, job.id, input.workDate), ids);
      const removed =
        gone.length > 0
          ? await listByIds(
              tx,
              ctx,
              gone.map((row) => row.id),
              access,
            )
          : [];
      return { entries: dto(after), created, updated: ids.length - created, removed };
    });
  }
});

async function listByIds(
  executor: Executor,
  ctx: DomainContext,
  ids: readonly string[],
  access: Access,
): Promise<ProductionEntryDTO[]> {
  if (ids.length === 0) return [];
  const closed = await closedMonths(executor, ctx.orgId);
  const found = await executor
    .select({ row: productionEntries, number: jobs.number, name: jobs.name })
    .from(productionEntries)
    .innerJoin(jobs, eq(jobs.id, productionEntries.jobId))
    .where(and(eq(productionEntries.orgId, ctx.orgId), inArray(productionEntries.id, [...new Set(ids)])));
  const byId = new Map(found.map((item) => [item.row.id, toProductionDTO(item.row, item, access, closed)]));
  return ids.map((id) => byId.get(id)).filter((entry): entry is ProductionEntryDTO => Boolean(entry));
}

async function removeEntries(
  ctx: DomainContext,
  ids: readonly string[],
  restore: boolean,
): Promise<ProductionEntryDTO[]> {
  const access = await requirePulse(ctx, 'production:log');
  const unique = [...new Set(ids)].filter(isUuid);
  if (unique.length === 0) return [];
  return inTx(async (tx) => {
    const found = await tx
      .select({ row: productionEntries, job: jobs })
      .from(productionEntries)
      .innerJoin(jobs, eq(jobs.id, productionEntries.jobId))
      .where(and(eq(productionEntries.orgId, ctx.orgId), inArray(productionEntries.id, unique)));
    const targets = found.filter((item) =>
      restore ? item.row.deletedAt !== null : item.row.deletedAt === null,
    );
    if (targets.length === 0) throw notFound(unique.length === 1 ? 'That entry' : 'Those entries');
    // Lines copied from Projects builds and program time come and go with Projects, never by hand.
    const owned =
      ctx.actorKind === 'integration' ? undefined : targets.find((item) => isProgramRef(item.row.sourceRef));
    if (owned) throw conflict(programLineRefusal(owned.row));
    await assertOpen(
      tx,
      ctx.orgId,
      targets.map((item) => item.row.workDate),
    );
    const touched = newTouched();
    const fixedJobs = new Set<string>();
    for (const { row, job } of targets) {
      const site = await getSiteRow(ctx, row.siteId, tx);
      await assertCanLogDay(tx, ctx, access, site.id, site.timezone, row.workDate);
      touched.jobIds.add(row.jobId);
      touchDay(touched, row.siteId, row.workDate);
      if (job.pricingModel === 'fixed') fixedJobs.add(job.id);
    }
    const targetIds = targets.map((item) => item.row.id);
    await tx
      .update(productionEntries)
      .set({
        deletedAt: restore ? null : new Date(),
        // A line Crew job hours took out and a person brings back is theirs to delete again for good
        // (sync-crew.ts brings back only lines it marks `crew_job.removed`).
        ...(restore ? { meta: sql`${productionEntries.meta} #- '{crew_job,removed}'` } : {}),
        version: sql`version + 1`,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(and(eq(productionEntries.orgId, ctx.orgId), inArray(productionEntries.id, targetIds)));
    await logActivity(
      tx,
      ctx,
      targets.map(({ row, job }) => ({
        verb: restore ? 'production.restored' : 'production.deleted',
        entityType: 'production',
        entityId: row.id,
        jobId: row.jobId,
        clientId: job.clientId,
        before: restore
          ? undefined
          : {
              workDate: row.workDate,
              shift: row.shift,
              laborClassId: row.laborClassId,
              unitsGood: row.unitsGood,
              hours: row.hours,
            },
        meta: { workDate: row.workDate },
      })),
    );
    await finishProduction(tx, ctx, restore ? targetIds : [], fixedJobs, touched);
    return listByIds(tx, ctx, targetIds, access);
  });
}

/** Soft deletes entries. The returned rows carry what `restoreProductionEntries` needs for undo. */
export const deleteProductionEntries = scoped(async function deleteProductionEntries(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<ProductionEntryDTO[]> {
  return removeEntries(ctx, ids, false);
});

/** Undo of a delete. Fails with CONFLICT when a new entry took the same job, day, shift and labor class. */
export const restoreProductionEntries = scoped(async function restoreProductionEntries(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<ProductionEntryDTO[]> {
  return removeEntries(ctx, ids, true);
});

export interface ProductionFilters {
  readonly jobId?: string | null;
  readonly clientId?: string | null;
  readonly siteId?: string | null;
  readonly laborClassId?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly source?: StreamSource | null;
  readonly needsHours?: boolean;
  readonly includeDeleted?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export const PRODUCTION_PAGE_DEFAULT = 1000;
export const PRODUCTION_PAGE_MAX = 10_000;

/** One page of entries and whether more are waiting (`GET /api/v1/production`). */
export interface ProductionPage {
  readonly rows: ProductionEntryDTO[];
  /** True when more rows match than this page holds. */
  readonly truncated: boolean;
  readonly limit: number;
  readonly offset: number;
  /** The `offset` of the next page, or null on the last page. */
  readonly nextOffset: number | null;
}

/** Entries across days, newest first, with a flag when the page stopped before the end. */
export const listProductionPage = scoped(async function listProductionPage(
  ctx: DomainContext,
  filters: ProductionFilters = {},
): Promise<ProductionPage> {
  const limit = Math.max(1, Math.min(filters.limit ?? PRODUCTION_PAGE_DEFAULT, PRODUCTION_PAGE_MAX));
  const offset = Math.max(filters.offset ?? 0, 0);
  // One extra row tells us whether there is a next page.
  const found = await queryProduction(ctx, filters, limit + 1, offset);
  const truncated = found.length > limit;
  return {
    rows: truncated ? found.slice(0, limit) : found,
    truncated,
    limit,
    offset,
    nextOffset: truncated ? offset + limit : null,
  };
});

/** Entries across days, newest first (`/log/entries`, a job's Work log, exports). */
export const listProduction = scoped(async function listProduction(
  ctx: DomainContext,
  filters: ProductionFilters = {},
): Promise<ProductionEntryDTO[]> {
  return queryProduction(
    ctx,
    filters,
    Math.min(filters.limit ?? PRODUCTION_PAGE_DEFAULT, PRODUCTION_PAGE_MAX),
    Math.max(filters.offset ?? 0, 0),
  );
});

async function queryProduction(
  ctx: DomainContext,
  filters: ProductionFilters,
  limit: number,
  offset: number,
): Promise<ProductionEntryDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  // A deleted job (or client) and its rows are for a person who may manage jobs (deleted.ts).
  const seesDeletedRows = await assertReadableRefs(
    ctx,
    { jobId: filters.jobId, clientId: filters.clientId },
    access,
  );
  const where: (SQL | undefined)[] = [eq(productionEntries.orgId, ctx.orgId)];
  if (!filters.includeDeleted) where.push(isNull(productionEntries.deletedAt));
  // Entries of a deleted job are out of every number, so they stay out of the lists too (the job page is gone).
  if (!seesDeletedRows || (!filters.includeDeleted && !filters.jobId)) where.push(isNull(jobs.deletedAt));
  if (filters.jobId) where.push(eq(productionEntries.jobId, filters.jobId));
  if (filters.clientId) where.push(eq(jobs.clientId, filters.clientId));
  if (filters.siteId) where.push(eq(productionEntries.siteId, filters.siteId));
  if (filters.laborClassId) where.push(eq(productionEntries.laborClassId, filters.laborClassId));
  if (filters.from) where.push(gte(productionEntries.workDate, filters.from));
  if (filters.to) where.push(lte(productionEntries.workDate, filters.to));
  if (filters.source) where.push(eq(productionEntries.source, filters.source));
  if (filters.needsHours) where.push(eq(productionEntries.hoursConfirmed, false));
  const closed = await closedMonths(db, ctx.orgId);
  const found = await db
    .select({
      row: productionEntries,
      number: jobs.number,
      name: jobs.name,
      revenueSource: jobs.revenueSource,
    })
    .from(productionEntries)
    .innerJoin(jobs, eq(jobs.id, productionEntries.jobId))
    .where(and(...where))
    .orderBy(
      desc(productionEntries.workDate),
      asc(jobs.number),
      asc(productionEntries.shift),
      asc(productionEntries.createdAt),
    )
    .limit(limit)
    .offset(offset);
  // Where units come from on a fed job, so Edit hides Scrap, Rework and Overtime there too (F-27).
  const mirrors = await programMirrorsByJob(db, ctx, [...new Set(found.map((item) => item.row.jobId))]);
  return found.map((item) => ({
    ...toProductionDTO(item.row, item, access, closed),
    unitsFrom: unitsSourceRefusal(feedOf(mirrors.get(item.row.jobId) ?? []).fed, item.revenueSource),
  }));
}

/**
 * The Log work day grid: one row per active job at the site (plus any job that already has an
 * entry that day), the day's other time and paid hours, the review state and the day totals.
 */
export const getLogGrid = scoped(async function getLogGrid(
  ctx: DomainContext,
  options: { date?: string | null; siteId?: string | null } = {},
): Promise<LogGridDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  const settings = await loadSettings(ctx.orgId);
  const site = await resolveSite(ctx, options.siteId);
  const today = todayInZone(site.timezone);
  const date = options.date ?? today;
  const closed = await closedMonths(db, ctx.orgId);
  const entries = await db
    .select({ row: productionEntries, number: jobs.number, name: jobs.name })
    .from(productionEntries)
    .innerJoin(jobs, eq(jobs.id, productionEntries.jobId))
    .where(
      and(
        eq(productionEntries.orgId, ctx.orgId),
        eq(productionEntries.siteId, site.id),
        eq(productionEntries.workDate, date),
        isNull(productionEntries.deletedAt),
        isNull(jobs.deletedAt),
      ),
    )
    .orderBy(asc(productionEntries.shift), asc(productionEntries.createdAt));
  const withEntries = [...new Set(entries.map((item) => item.row.jobId))];
  const jobRows = await db
    .select({
      job: jobs,
      clientName: clients.name,
      standardUph: jobStats.standardUph,
      unitsDone: jobStats.unitsGood,
    })
    .from(jobs)
    .innerJoin(clients, eq(clients.id, jobs.clientId))
    .leftJoin(jobStats, eq(jobStats.jobId, jobs.id))
    .where(
      and(
        eq(jobs.orgId, ctx.orgId),
        eq(jobs.siteId, site.id),
        isNull(jobs.deletedAt),
        withEntries.length > 0
          ? sql`(${jobs.status} = 'active' AND (${jobs.startDate} IS NULL OR ${jobs.startDate} <= ${date}::date) OR ${inArray(jobs.id, withEntries)})`
          : sql`(${jobs.status} = 'active' AND (${jobs.startDate} IS NULL OR ${jobs.startDate} <= ${date}::date))`,
      ),
    )
    .orderBy(asc(clients.name), asc(jobs.number));
  // Projects tasks each job can tag (0014): one read of the links, one read of the tasks.
  const links =
    jobRows.length > 0
      ? await db
          .select({ jobId: jobLinks.jobId, projectId: jobLinks.targetId })
          .from(jobLinks)
          .where(
            and(
              eq(jobLinks.orgId, ctx.orgId),
              eq(jobLinks.targetType, 'pm_project'),
              inArray(
                jobLinks.jobId,
                jobRows.map((item) => item.job.id),
              ),
            ),
          )
      : [];
  const taggedIds = [
    ...new Set(entries.map((item) => item.row.pmTaskId).filter((id): id is string => Boolean(id))),
  ];
  const allTasks =
    links.length > 0
      ? await tasksOfProjects(ctx, [...new Set(links.map((link) => link.projectId))], taggedIds)
      : [];
  const linkedJobIds = [...new Set(links.map((link) => link.jobId))];
  // The last task a person typed. Build and program time lines from Projects (`pmb:`, `pmt:`) hold
  // their own task, so a new grid line on that task would land on the Projects line and be refused.
  const lastTasks =
    linkedJobIds.length > 0
      ? await rows<{ job_id: string; pm_task_id: string }>(
          db,
          sql`SELECT DISTINCT ON (job_id) job_id::text AS job_id, pm_task_id::text AS pm_task_id
              FROM pulse.production_entries
             WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND pm_task_id IS NOT NULL AND work_date <= ${date}::date
               AND (source_ref IS NULL OR (source_ref NOT LIKE 'pmb:%' AND source_ref NOT LIKE 'pmt:%'))
               AND job_id IN (${sql.join(
                 linkedJobIds.map((id) => sql`${id}::uuid`),
                 sql`, `,
               )})
             ORDER BY job_id, work_date DESC, updated_at DESC`,
        )
      : [];
  const lastTaskOf = new Map(lastTasks.map((row) => [row.job_id, row.pm_task_id]));
  const keptTaskIds = new Set(taggedIds);
  const tasksOfJob = (jobId: string): LogGridTaskDTO[] => {
    const projects = new Set(links.filter((link) => link.jobId === jobId).map((link) => link.projectId));
    // Floor tasks only when the project has a Floor section; done tasks only where a line of the day still uses one.
    return pickableTasks(
      allTasks.filter((task) => projects.has(task.projectId)),
      keptTaskIds,
    ).map((task) => ({
      id: task.id,
      ref: `${task.projectKey}-${task.number}`,
      title: task.title,
      done: task.done,
      gone: task.gone,
    }));
  };
  // Where units come from on a job Projects feeds, so the grid says it before anyone types (F-27).
  const mirrors = await programMirrorsByJob(
    db,
    ctx,
    jobRows.map((item) => item.job.id),
  );
  const gridRows: LogGridRowDTO[] = jobRows.map(({ job, clientName, standardUph, unitsDone }) => ({
    jobId: job.id,
    jobNumber: job.number,
    jobName: job.name,
    clientName,
    unitLabel: job.unitLabel,
    status: job.status as JobStatusValue,
    defaultLaborClassId: job.defaultLaborClassId,
    usualCrew: job.usualCrew ?? [],
    targetUph: standardUph ?? job.standardUph ?? null,
    plannedUnits: job.plannedUnits,
    unitsDone: unitsDone ?? '0',
    entries: entries
      .filter((item) => item.row.jobId === job.id)
      .map((item) => toProductionDTO(item.row, item, access, closed)),
    // Only a project with tasks to pick turns tagging on: a linked project with no tasks shows nothing.
    hasProject: tasksOfJob(job.id).some((task) => !task.gone),
    tasks: tasksOfJob(job.id),
    lastTaskId: lastTaskOf.get(job.id) ?? null,
    unitsFrom: unitsSourceRefusal(feedOf(mirrors.get(job.id) ?? []).fed, job.revenueSource),
  }));
  const [indirect, paid, reviewRows, crewHours] = await Promise.all([
    listIndirect(ctx, { siteId: site.id, from: date, to: date }),
    listPaidHours(ctx, { siteId: site.id, from: date, to: date }),
    db
      .select()
      .from(dayReviews)
      .where(
        and(eq(dayReviews.orgId, ctx.orgId), eq(dayReviews.siteId, site.id), eq(dayReviews.workDate, date)),
      ),
    // Crew time clock suggestions (docs/crew/SPEC.md 8.2): read only, never for a day ahead, quiet when Crew is absent.
    date > today ? Promise.resolve([]) : crewJobSuggestions(ctx, { siteId: site.id, date }).catch(() => []),
  ]);
  const shownJobs = new Set(gridRows.map((row) => row.jobId));
  // A job whose day still holds Crew job labor the sync wrote (its own line, or a warehouse line it
  // filled in) gets no "Use these hours" chip: saving the chip as well would count the hours twice.
  // Once that labor is back to 0 (the Crew week was reopened) the chip shows again (docs/crew/SPEC.md 8.2).
  const crewWritten = new Set(
    entries
      .filter((item) =>
        holdsCrewJobLabor({
          source: item.row.source,
          sourceRef: item.row.sourceRef,
          hours: item.row.hours,
          overtimeHours: item.row.overtimeHours,
          setupHours: item.row.setupHours,
          headcount: item.row.headcount,
          meta: item.row.meta,
        }),
      )
      .map((item) => item.row.jobId),
  );
  const monthClosed = closed.has(monthStart(date));
  // A day after today is read only for everyone: work that was done cannot be dated ahead.
  const lockedReason = monthClosed
    ? 'This month is closed.'
    : date > today
      ? FUTURE_DAY
      : await dayLockReason(db, ctx, access, site.id, site.timezone, date);
  const sum = (values: readonly string[]): string =>
    values.reduce((total, value) => total + Number(value), 0).toFixed(2);
  return {
    date,
    siteId: site.id,
    today,
    shiftHours: settings.defaultShiftHours,
    rows: gridRows,
    indirect,
    paid,
    review: reviewRows[0] ? toDayReviewDTO(reviewRows[0]) : null,
    monthClosed,
    canEdit: lockedReason === null,
    lockedReason,
    totals: {
      unitsGood: entries.reduce((total, item) => total + Number(item.row.unitsGood), 0).toFixed(3),
      hours: sum(entries.map((item) => item.row.hours)),
      indirectHours: sum(indirect.map((item) => item.hours)),
      paidHours: sum(paid.map((item) => item.paidHours)),
    },
    crewHours: crewHours
      .filter((item) => shownJobs.has(item.pulseJobId) && !crewWritten.has(item.pulseJobId))
      .map((item) => ({
        jobId: item.pulseJobId,
        laborClassId: item.pulseLaborClassId,
        laborHours: item.laborHours,
        people: item.people,
        stillWorking: item.stillWorking,
      })),
  };
});

/** The crew lines of the most recent earlier day for each job at the site ("Copy yesterday's crew"). */
export const getPreviousCrew = scoped(async function getPreviousCrew(
  ctx: DomainContext,
  options: { date: string; siteId?: string | null },
): Promise<PreviousCrewDTO[]> {
  await requirePulse(ctx, 'production:log');
  const site = await resolveSite(ctx, options.siteId);
  const found = await rows<{
    job_id: string;
    work_date: string;
    labor_class_id: string | null;
    shift: string;
    headcount: string | null;
    hours: string;
  }>(
    db,
    sql`SELECT p.job_id, to_char(p.work_date, 'YYYY-MM-DD') AS work_date, p.labor_class_id, p.shift, p.headcount::text, p.hours::text
          FROM pulse.production_entries p
          JOIN pulse.jobs pj ON pj.id = p.job_id AND pj.deleted_at IS NULL
          JOIN (
            SELECT job_id, max(work_date) AS d FROM pulse.production_entries
             WHERE org_id = ${ctx.orgId} AND site_id = ${site.id} AND deleted_at IS NULL AND hours > 0 AND work_date < ${options.date}::date AND work_date >= ${options.date}::date - 30
             GROUP BY job_id
          ) last ON last.job_id = p.job_id AND last.d = p.work_date
         WHERE p.org_id = ${ctx.orgId} AND p.site_id = ${site.id} AND p.deleted_at IS NULL AND p.hours > 0
         ORDER BY p.job_id, p.shift, p.created_at`,
  );
  const out = new Map<
    string,
    {
      jobId: string;
      workDate: string;
      lines: { laborClassId: string | null; shift: string; headcount: string | null; hours: string }[];
    }
  >();
  for (const row of found) {
    const entry = out.get(row.job_id) ?? { jobId: row.job_id, workDate: row.work_date, lines: [] };
    entry.lines.push({
      laborClassId: row.labor_class_id,
      shift: row.shift,
      headcount: row.headcount,
      hours: row.hours,
    });
    out.set(row.job_id, entry);
  }
  return [...out.values()];
});
