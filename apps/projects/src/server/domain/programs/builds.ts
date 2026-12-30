/**
 * Builds (docs/programs/SPEC.md D8, A1, A2, 4.2 `builds.ts`). A build is a `pm.tasks` row with
 * `kind = 'build'` plus its 1 to 1 `pm.builds` row. Builds live in a program or in an ordinary
 * project. Every write checks permissions and locks, runs in one transaction with activity rows,
 * refreshes the ledger when money can change, and queues a Pulse refresh in the same transaction.
 */
import 'server-only';
import { projectFieldVisible, projectOrgRole } from '@kitstak/pm-bridge/permissions';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { runId as engineRunId } from '@kitstak/programs-engine/runs';
import { addDays, monthOf } from '@kitstak/programs-engine/calendar';
import { buildRateProblem, resolveUnitPrice } from '@kitstak/programs-engine/price';
import {
  fromScaled,
  maxCents,
  mulQuantityPrice,
  quantityToScaled,
  ZERO,
} from '@kitstak/programs-engine/money';
import { nextWorkDay } from '@kitstak/programs-engine/schedule';
import { db, type Executor } from '@/server/db';
import { isIsoDate } from '@/lib/dates';
import { ranksBetween } from '@/lib/rank';
import {
  builds,
  programVariants,
  tasks,
  watchers,
  type Build,
  type Project,
  type ProgramSettingsRow,
  type Status,
} from '@/server/db/schema';
import { conflict, invalid, isDomainError, locked, notFound } from '@/server/errors';
import { PLANNED_FROM_LABELS, type PlannedFrom } from '@/lib/constants';
import { routes } from '@/lib/routes';
import { taskKey } from '@/lib/task-key';
import type { BuildDTO, BuildsPageDTO, IsoDate } from '@/lib/program-types';
import { cleanText, type DomainContext } from '../_shared';
import { requireProject, requireTask, visibleProjectIds } from '../access';
import { filterOrgMembers } from '../people';
import { logActivity } from '../activity';
import { notify } from '../notifications';
import { defaultStatus, insertTask, nextTaskNumber, projectStatuses } from '../tasks';
import { selectTaskSummaries } from '../task-queries';
import {
  calendarFor,
  centsOut,
  dayText,
  lockSettings,
  pgError,
  todayInZone,
  versionConflict,
} from './_program';
import { requireProgram, seesMoney } from './access';
import { cancelOutputMonths } from './build-hooks';
import { emitProgramChanged } from './events';
import { refreshLedgerFor } from './ledger';
import { assertOpen, containerLocks, isLocked, type ProgramLocks } from './locks';
import { jobPricesFor, resolvePostings } from './postings';
import { restampOutput, versionsFor } from './pricing';
import { storeRecordLink } from './record-link-store';

const MAX_ROWS = 500;
const QTY = /^\d{1,8}(\.\d{1,3})?$/;

/**
 * Postgres and library throws inside a build write become a message the planner and the agent
 * can show. Anything else still surfaces as an internal error. The original error is logged
 * before it is replaced, so a real bug still leaves a trace.
 *
 * `plan` maps the errors a plan or edit of builds can cause. `status` is for cancel and restore,
 * where the same transaction also refreshes the ledger and writes activity: only a timeout is
 * mapped there, so a ledger bug is not reported as bad input.
 */
function buildWriteError(error: unknown, scope: 'plan' | 'status' = 'plan'): never {
  if (isDomainError(error)) throw error;
  const mapped = scope === 'plan' ? planWriteError(error) : statusWriteError(error);
  if (!mapped) throw error;
  console.error('[programs] build write failed', error);
  throw mapped;
}

function statusWriteError(error: unknown): Error | null {
  const pg = pgError(error);
  if (pg?.code === '57014') return invalid('That change took too long. Try fewer builds at once.');
  return null;
}

function planWriteError(error: unknown): Error | null {
  if (error instanceof RangeError) return invalid('Use a quantity with up to 3 decimals, below 100,000,000.');
  const pg = pgError(error);
  if (!pg) return null;
  const text = pg.message ?? '';
  switch (pg.code) {
    case '23502':
      return invalid(
        pg.column
          ? `A required field was empty (${pg.column.replace(/_/g, ' ')}).`
          : 'A required field was empty.',
      );
    case '23514':
      return pg.constraint === 'builds_planned_qty_check'
        ? invalid('Use a quantity above 0 and below 100,000,000.')
        : invalid('That build did not pass a check. Look at the quantity, date and variant.');
    case '22P02':
      return invalid('A number or date was not valid.');
    case '22007':
    case '22008':
      return invalid('Pick a valid build date.', { buildDate: 'Pick a valid date.' });
    case '22023':
      // Only an unknown time zone name. Other bad parameters stay internal.
      return /time zone/i.test(text)
        ? invalid("This program's time zone is not valid. Fix it in program settings.")
        : null;
    case '57014':
      return invalid('That change took too long. Try fewer builds at once.');
    case '23505':
      return conflict('Those builds collide with a row that already exists. Reload and try again.');
    case '23503':
      return invalid('A variant, status or person on this plan no longer exists.');
    case 'KP105':
      return text.includes('variant_of_other_program')
        ? invalid('That variant is not part of this program.')
        : invalid('A build did not match its task. Reload and try again.');
    case 'KP101':
      return invalid('A build cannot be a subtask.');
    default:
      return null;
  }
}

// --- Containers ----------------------------------------------------------------------------------

export interface BuildContainer {
  readonly project: Project;
  readonly settings: ProgramSettingsRow | null;
  readonly programId: string | null;
  readonly seesMoney: boolean;
  readonly timezone: string;
}

/** A program (by key) or a project (by key) that can hold builds, checked for `action`. */
export async function requireContainer(
  ctx: DomainContext,
  containerKey: string,
  action:
    | 'project:read'
    | 'build:plan'
    | 'output:log'
    | 'task:create'
    | 'task:update'
    | 'task:delete' = 'project:read',
  executor: Executor = db,
): Promise<BuildContainer> {
  const { project } = await requireProject(
    ctx,
    /^[0-9a-f-]{36}$/i.test(containerKey) ? { id: containerKey } : { key: containerKey },
    'project:read',
    executor,
  );
  if (project.kind === 'program') {
    const programAction =
      action === 'task:create' || action === 'task:update'
        ? 'build:plan'
        : action === 'task:delete'
          ? 'build:plan'
          : action;
    const access = await requireProgram(ctx, { id: project.id }, programAction, executor);
    return {
      project,
      settings: access.settings,
      programId: project.id,
      seesMoney: access.caps.seesMoney,
      timezone: access.settings.timezone,
    };
  }
  const projectAction = action === 'build:plan' || action === 'output:log' ? 'task:update' : action;
  await requireProject(ctx, { id: project.id }, projectAction, executor);
  const zone = await executor.execute(
    sql`select timezone from pm.org_calendar where org_id = ${ctx.orgId}::uuid`,
  );
  const timezone =
    (zone as unknown as { rows: { timezone: string }[] }).rows[0]?.timezone ?? 'America/Chicago';
  const orgRole = projectOrgRole(ctx.assignments, ctx.orgRole, project.id);
  // Builds in a project carry no card; money there is the build rate and the job price.
  return {
    project,
    settings: null,
    programId: null,
    seesMoney:
      ctx.actorKind !== 'user' ||
      (projectFieldVisible(ctx.assignments, project.id) &&
        (orgRole === 'owner' || orgRole === 'admin' || project.ownerId === ctx.userId)),
    timezone,
  };
}

// --- Titles ----------------------------------------------------------------------------------------

/** `{variant} · {date}` with `{variant}`, `{date}`, `{qty}`, `{program}` and `{sku}`. */
export function buildTitle(
  pattern: string | null | undefined,
  values: { variant: string | null; date: IsoDate; qty: string; program: string; sku: string | null },
): string {
  const text = (pattern || '{variant} · {date}')
    .replaceAll('{variant}', values.variant ?? 'Build')
    .replaceAll('{date}', dayText(values.date))
    .replaceAll('{qty}', fromScaled(quantityToScaled(values.qty), 3).replace(/\.?0+$/, ''))
    .replaceAll('{program}', values.program)
    .replaceAll('{sku}', values.sku ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .trim();
  return text || `Build · ${dayText(values.date)}`;
}

/**
 * A title note (quick add's work order) goes after the variant in the pattern title, like
 * "DW-FP-18-10 · WO1462 · Dec 4". A typed title gets it at the end unless it already has it.
 */
function titleWithNote(
  typed: string | null | undefined,
  note: string | null | undefined,
  pattern: string | null | undefined,
  values: Parameters<typeof buildTitle>[1],
): string {
  const extra = note?.trim();
  const own = typed?.trim();
  if (own) return extra && !own.toLowerCase().includes(extra.toLowerCase()) ? `${own} · ${extra}` : own;
  if (!extra) return buildTitle(pattern, values);
  const base = pattern || '{variant} · {date}';
  return buildTitle(
    base.includes('{variant}') ? base.replace('{variant}', `{variant} · ${extra}`) : `${base} · ${extra}`,
    values,
  );
}

// --- Insert ----------------------------------------------------------------------------------------

export interface InsertBuildInput {
  readonly variantId?: string | null;
  readonly buildDate: IsoDate;
  readonly plannedQty: string | number;
  readonly title?: string | null;
  /** Text the title carries after the variant (quick add's work order). */
  readonly titleNote?: string | null;
  readonly assigneeId?: string | null;
  readonly statusId?: string | null;
  readonly rateOverride?: string | null;
  readonly rateOverrideReason?: string | null;
  readonly plannedFrom?: PlannedFrom;
  readonly unplanned?: boolean;
  readonly scheduleId?: string | null;
  readonly scheduleDate?: IsoDate | null;
  readonly splitFromId?: string | null;
  readonly description?: string | null;
  /** The outside work order number; builds with the same number roll up to one work order. */
  readonly workOrderRef?: string | null;
  readonly customerDueOn?: IsoDate | null;
  readonly held?: boolean;
  readonly holdReason?: string | null;
}

/** A work order number as stored: trimmed, null when blank. Throws when it is too long. */
export function cleanWorkOrderRef(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (!text) return null;
  if (text.length > 64)
    throw invalid('Use 64 characters or fewer for the work order number.', {
      workOrderRef: 'Use 64 characters or fewer.',
    });
  return text;
}

/** A quantity from the planner (text) or the agent (a JSON number or a numeric string). */
function asQty(value: string | number): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw invalid('Use a number with up to 3 decimals.', {
        plannedQty: 'Use a number with up to 3 decimals.',
      });
    return String(value);
  }
  return value.trim();
}

function assertQty(qty: string, field = 'plannedQty'): void {
  if (!QTY.test(qty))
    throw invalid('Use a number with up to 3 decimals.', { [field]: 'Use a number with up to 3 decimals.' });
}

/** Inserts one build (task row and builds row) in `tx`. No permission check: callers check. */
export async function insertBuild(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  input: InsertBuildInput,
  options: {
    readonly statusList?: readonly Status[];
    readonly quiet?: boolean;
    readonly logVerb?: string;
  } = {},
): Promise<{ taskId: string; number: number }> {
  if (!isIsoDate(input.buildDate))
    throw invalid('Pick a valid build date.', { buildDate: 'Pick a valid date.' });
  const plannedQty = asQty(input.plannedQty);
  assertQty(plannedQty);
  if (input.rateOverride) {
    const problem = buildRateProblem(input.rateOverride);
    if (problem) throw invalid(problem, { rateOverride: problem });
  }
  let variant: { id: string; name: string; sku: string | null } | null = null;
  if (input.variantId) {
    if (!container.programId) throw invalid('Builds in a project have no variant.');
    const [row] = await tx
      .select({
        id: programVariants.id,
        name: programVariants.name,
        sku: programVariants.sku,
        status: programVariants.status,
      })
      .from(programVariants)
      .where(
        and(
          eq(programVariants.id, input.variantId),
          eq(programVariants.programId, container.programId),
          isNull(programVariants.deletedAt),
        ),
      );
    if (!row)
      throw invalid('That variant is not part of this program.', {
        variantId: 'Pick a variant of this program.',
      });
    variant = row;
  }
  const title = titleWithNote(input.title, input.titleNote, container.settings?.buildTitlePattern, {
    variant: variant?.name ?? null,
    date: input.buildDate,
    qty: plannedQty,
    program: container.project.key,
    sku: variant?.sku ?? null,
  });
  const task = await insertTask(
    tx,
    ctx,
    container.project,
    {
      projectId: container.project.id,
      title,
      description: input.description ?? null,
      statusId: input.statusId ?? null,
      assigneeId: input.assigneeId ?? null,
      startDate: input.buildDate,
      dueDate: input.buildDate,
    },
    { kind: 'build', statusList: options.statusList, quiet: options.quiet, logVerb: options.logVerb },
  );
  await tx.insert(builds).values({
    taskId: task.id,
    orgId: ctx.orgId,
    containerId: container.project.id,
    programId: container.programId,
    variantId: variant?.id ?? null,
    buildDate: input.buildDate,
    plannedQty,
    plannedFrom: input.plannedFrom ?? 'manual',
    rateOverride: input.rateOverride ?? null,
    rateOverrideReason: input.rateOverride ? (input.rateOverrideReason ?? null) : null,
    unplanned: input.unplanned ?? false,
    scheduleId: input.scheduleId ?? null,
    scheduleDate: input.scheduleDate ?? null,
    occurrenceVariantId: input.scheduleId ? (variant?.id ?? null) : null,
    splitFromId: input.splitFromId ?? null,
    workOrderRef: cleanWorkOrderRef(input.workOrderRef),
    customerDueOn: input.customerDueOn ?? null,
    held: input.held ?? false,
    holdReason: input.held ? (input.holdReason ?? null) : null,
  });
  return { taskId: task.id, number: task.number };
}

// --- Reads -----------------------------------------------------------------------------------------

interface FactsRow {
  task_id: string;
  container_kind: 'project' | 'program';
  program_id: string | null;
  variant_id: string | null;
  variant_name: string | null;
  variant_color: string | null;
  build_date: string;
  planned_qty: string;
  planned_from: PlannedFrom;
  prior_qty: string;
  setup_open: boolean;
  built_qty: string;
  scrap_qty: string;
  unplanned: boolean;
  closed_short: boolean;
  close_reason: string | null;
  split_from_id: string | null;
  split_key: string | null;
  rate_override: string | null;
  rate_override_reason: string | null;
  finished_on: string | null;
  first_finished_on: string | null;
  schedule_id: string | null;
  version: number;
  revenue_cents: string | null;
  status_category: string;
}

async function buildFacts(
  executor: Executor,
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, FactsRow>> {
  if (ids.length === 0) return new Map();
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const result = await executor.execute(
    sql`select b.task_id::text as task_id, p.kind as container_kind, b.program_id::text as program_id, b.variant_id::text as variant_id,
               v.name as variant_name, v.color as variant_color, b.build_date::text as build_date, b.planned_qty::text as planned_qty,
               b.prior_qty::text as prior_qty,
               (b.program_id is not null and s.category='todo' and b.first_finished_on is null and b.split_from_id is null
                 and not exists(select 1 from pm.build_output o where o.build_id=b.task_id)) as setup_open,
               b.planned_from, b.built_qty::text as built_qty, b.scrap_qty::text as scrap_qty, b.unplanned, b.closed_short, b.close_reason,
               b.split_from_id::text as split_from_id, sp.key || '-' || st.number::text as split_key,
               b.rate_override::text as rate_override, b.rate_override_reason, b.finished_on::text as finished_on, b.first_finished_on::text as first_finished_on,
               b.schedule_id::text as schedule_id, b.version, s.category as status_category,
               (select coalesce(sum(o.revenue_cents), 0)::text from pm.build_output o where o.build_id = b.task_id and o.deleted_at is null) as revenue_cents
          from pm.builds b
          join pm.tasks t on t.id = b.task_id
          join pm.projects p on p.id = t.project_id
          join pm.statuses s on s.id = t.status_id
          left join pm.program_variants v on v.id = b.variant_id
          left join pm.tasks st on st.id = b.split_from_id
          left join pm.projects sp on sp.id = st.project_id and sp.id in ${visibleProjectIds(ctx)}
         where b.org_id = ${ctx.orgId}::uuid and b.task_id in (${list})`,
  );
  return new Map((result as unknown as { rows: FactsRow[] }).rows.map((row) => [row.task_id, row]));
}

/**
 * The Done confirmation choice (5.8): a build that is not done now but finished before, on an
 * earlier day of a month that is still open, charges its batch fee on that first day unless the
 * person picks the new date. Null when there is no choice to make.
 */
function rechargeChoice(
  fact: FactsRow,
  locks: ProgramLocks | null,
  today: IsoDate,
  goesToJob: boolean,
): BuildDTO['build']['rechargeChoice'] {
  const first = fact.first_finished_on;
  if (!first || fact.finished_on || fact.status_category === 'done' || fact.status_category === 'cancelled')
    return null;
  if (first >= today || (locks && isLocked(locks, first, { goesToJob }))) return null;
  return {
    firstFinishedOn: first,
    firstText: `Charge the batch fee on ${dayText(first)} (first finished)`,
    newText: 'Charge on the new date',
  };
}

/** BuildDTOs for task ids of one container, in the order given. */
export async function loadBuildDTOs(
  executor: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  ids: readonly string[],
  locks?: ProgramLocks | null,
): Promise<BuildDTO[]> {
  if (ids.length === 0) return [];
  const [summaries, facts] = await Promise.all([
    selectTaskSummaries(inArray(tasks.id, [...ids]), { executor }),
    buildFacts(executor, ctx, ids),
  ]);
  const theLocks = locks === undefined ? await containerLocks(ctx, container, executor) : locks;
  const versions = await versionsFor(executor, ctx, container.programId);
  const postings = await resolvePostings(executor, ctx, {
    programId: container.programId,
    buildIds: [...ids],
  });
  const today = todayInZone(container.timezone);
  const hidden = !container.seesMoney;
  const byId = new Map(summaries.map((row) => [row.id, row]));
  const out: BuildDTO[] = [];
  for (const id of ids) {
    const summary = byId.get(id);
    const fact = facts.get(id);
    if (!summary || !fact) continue;
    const target = postings.targets.get(id) ?? { posting: 'unbilled' as const, jobId: null };
    const job = target.jobId
      ? target.posting === 'build_job'
        ? postings.buildJobs.get(id)
        : postings.programJob
      : null;
    let currentPrice: BuildDTO['build']['currentPrice'] = null;
    if (!hidden) {
      const jobPrices = await jobPricesFor(executor, ctx, postings, target.jobId);
      const day = fact.build_date > today ? fact.build_date : today;
      try {
        const price = resolveUnitPrice({
          workDate: day,
          variantId: fact.variant_id,
          buildOverride: fact.rate_override,
          versions,
          jobPrices,
        });
        currentPrice = { unitPrice: price.unitPrice, source: price.source };
      } catch {
        currentPrice = null;
      }
    }
    const goesToJob = target.posting === 'build_job' || target.posting === 'program_job';
    const remaining = maxCents(
      ZERO,
      quantityToScaled(fact.planned_qty) -
        quantityToScaled(fact.built_qty) -
        quantityToScaled(fact.prior_qty),
    );
    out.push({
      ...summary,
      kind: 'build',
      build: {
        containerKind: fact.container_kind,
        programId: fact.program_id,
        variantId: fact.variant_id,
        variantName: fact.variant_name,
        variantColor: fact.variant_color,
        buildDate: fact.build_date,
        plannedQty: fact.planned_qty,
        plannedFrom: fact.planned_from,
        plannedFromText: PLANNED_FROM_LABELS[fact.planned_from] ?? 'Typed',
        priorQty: fact.prior_qty,
        setupOpen: fact.setup_open,
        builtQty: fact.built_qty,
        remainingQty: fromScaled(
          fact.status_category === 'done' || fact.status_category === 'cancelled' ? ZERO : remaining,
          3,
        ),
        scrapQty: fact.scrap_qty,
        unplanned: fact.unplanned,
        closedShort: fact.closed_short,
        closeReason: fact.close_reason,
        splitFrom:
          fact.split_from_id && fact.split_key ? { id: fact.split_from_id, key: fact.split_key } : null,
        rateOverride: hidden ? null : fact.rate_override,
        rateOverrideReason: hidden ? null : fact.rate_override_reason,
        currentPrice,
        revenueCents: centsOut(fact.revenue_cents, hidden),
        posting: target.posting,
        pulseJob: job && target.jobId ? { id: target.jobId, number: job.facts?.number ?? '' } : null,
        finishedOn: fact.finished_on,
        firstFinishedOn: fact.first_finished_on,
        rechargeChoice: rechargeChoice(fact, theLocks, today, postings.programJob?.live === true),
        batchFeeLocked: Boolean(
          fact.finished_on &&
          theLocks &&
          isLocked(theLocks, fact.finished_on, { goesToJob: postings.programJob?.live === true }),
        ),
        runId: engineRunId({ scheduleId: fact.schedule_id, date: fact.build_date }),
        scheduleId: fact.schedule_id,
        locked: Boolean(theLocks && isLocked(theLocks, fact.build_date, { goesToJob })),
        version: Number(fact.version),
      },
    });
  }
  return out;
}

export interface ListBuildsOptions {
  readonly from?: IsoDate;
  readonly to?: IsoDate;
  readonly status?: readonly string[];
  readonly variantIds?: readonly string[];
  readonly assigneeIds?: readonly string[];
  readonly runId?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

/** Builds of a container in a date window (default today minus 14 to plus 14 days). */
export async function listBuilds(
  ctx: DomainContext,
  containerKey: string,
  options: ListBuildsOptions = {},
): Promise<BuildsPageDTO> {
  const container = await requireContainer(ctx, containerKey);
  const today = todayInZone(container.timezone);
  let from = options.from ?? addDays(today, -14);
  let to = options.to ?? addDays(today, 14);
  if (options.runId) {
    const match = /^run:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(options.runId);
    if (match) {
      from = match[2]!;
      to = match[2]!;
    }
  }
  const limit = Math.min(Math.max(options.limit ?? 200, 1), MAX_ROWS);
  const conditions = [
    sql`b.org_id = ${ctx.orgId}::uuid`,
    sql`b.container_id = ${container.project.id}::uuid`,
    sql`t.deleted_at is null`,
    sql`b.build_date between ${from}::date and ${to}::date`,
  ];
  if (options.status?.length) {
    const categories = options.status.filter((value) =>
      ['todo', 'in_progress', 'done', 'cancelled'].includes(value),
    );
    const ids = options.status.filter((value) => /^[0-9a-f-]{36}$/i.test(value));
    const parts = [];
    if (categories.length)
      parts.push(
        sql`s.category in (${sql.join(
          categories.map((c) => sql`${c}`),
          sql`, `,
        )})`,
      );
    if (ids.length)
      parts.push(
        sql`t.status_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    if (parts.length) conditions.push(sql`(${sql.join(parts, sql` or `)})`);
  }
  if (options.variantIds?.length)
    conditions.push(
      sql`b.variant_id in (${sql.join(
        options.variantIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
  if (options.assigneeIds?.length) {
    const ids = options.assigneeIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    const none = options.assigneeIds.includes('none');
    const parts = [];
    if (ids.length)
      parts.push(
        sql`t.assignee_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    if (none) parts.push(sql`t.assignee_id is null`);
    if (parts.length) conditions.push(sql`(${sql.join(parts, sql` or `)})`);
  }
  if (options.runId) {
    const match = /^run:([^:]+):/.exec(options.runId);
    if (match?.[1] === 'manual') conditions.push(sql`b.schedule_id is null`);
    else if (match?.[1]) conditions.push(sql`b.schedule_id = ${match[1]}::uuid`);
  }
  if (options.cursor) {
    const [date, id] = Buffer.from(options.cursor, 'base64url').toString('utf8').split('|');
    if (date && id && /^\d{4}-\d{2}-\d{2}$/.test(date))
      conditions.push(sql`(b.build_date, b.task_id) > (${date}::date, ${id}::uuid)`);
  }
  const result = await db.execute(
    sql`select b.task_id::text as id, b.build_date::text as build_date
          from pm.builds b join pm.tasks t on t.id = b.task_id join pm.statuses s on s.id = t.status_id
         where ${sql.join(conditions, sql` and `)}
         order by b.build_date, b.task_id
         limit ${limit + 1}`,
  );
  const rows = (result as unknown as { rows: { id: string; build_date: string }[] }).rows;
  const page = rows.slice(0, limit);
  const items = await loadBuildDTOs(
    db,
    ctx,
    container,
    page.map((row) => row.id),
  );
  const last = page.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(`${last.build_date}|${last.id}`, 'utf8').toString('base64url')
        : null,
    window: { from, to },
    moneyHidden: !container.seesMoney,
  };
}

async function containerOfTask(
  ctx: DomainContext,
  taskId: string,
  action: Parameters<typeof requireContainer>[2],
  executor: Executor = db,
): Promise<{ container: BuildContainer; build: Build }> {
  const { task } = await requireTask(ctx, taskId, 'project:read', executor);
  if (task.kind !== 'build') throw notFound('That build');
  const [build] = await executor.select().from(builds).where(eq(builds.taskId, taskId));
  if (!build) throw notFound('That build');
  const container = await requireContainer(ctx, task.projectId, action, executor);
  return { container, build };
}

export async function getBuild(ctx: DomainContext, taskId: string): Promise<BuildDTO> {
  const { container } = await containerOfTask(ctx, taskId, 'project:read');
  const [dto] = await loadBuildDTOs(db, ctx, container, [taskId]);
  if (!dto) throw notFound('That build');
  return dto;
}

// --- Create ----------------------------------------------------------------------------------------

export interface CreateBuildInput {
  readonly variantId?: string | null;
  readonly buildDate: IsoDate;
  readonly plannedQty: string | number;
  readonly title?: string | null;
  readonly titleNote?: string | null;
  readonly assigneeId?: string | null;
  readonly statusId?: string | null;
  readonly rateOverride?: string | null;
  readonly reason?: string | null;
  readonly plannedFrom?: PlannedFrom;
}

export async function createBuild(
  ctx: DomainContext,
  containerKey: string,
  input: CreateBuildInput,
): Promise<BuildDTO> {
  const container = await requireContainer(ctx, containerKey, 'build:plan');
  if (container.project.archivedAt) throw invalid('This program is archived. Restore it to add builds.');
  const created = await db.transaction(async (tx) => {
    try {
      const locks = await containerLocks(ctx, container, tx);
      if (locks) assertOpen(locks, input.buildDate, { goesToJob: false });
      return await insertBuild(tx, ctx, container, {
        variantId: input.variantId ?? null,
        buildDate: input.buildDate,
        plannedQty: input.plannedQty,
        title: input.title,
        titleNote: input.titleNote,
        assigneeId: input.assigneeId,
        statusId: input.statusId,
        rateOverride: input.rateOverride ? input.rateOverride.replace(/[$,\s]/g, '') : null,
        rateOverrideReason: input.reason ?? null,
        plannedFrom: input.plannedFrom ?? 'manual',
      });
    } catch (error) {
      buildWriteError(error);
    }
  });
  return getBuild(ctx, created.taskId);
}

export interface CreateBuildsRow {
  readonly variantId: string | null;
  readonly buildDate: IsoDate;
  readonly plannedQty: string | number;
  readonly assigneeId?: string | null;
  readonly title?: string | null;
  /** Text the title carries after the variant (the planner's Title note, like a WO number). */
  readonly titleNote?: string | null;
}

/** Planner and imports: up to 500 rows in one transaction. Rows on locked days are skipped. */
export async function createBuilds(
  ctx: DomainContext,
  key: string,
  rows: readonly CreateBuildsRow[],
  options: { readonly plannedFrom?: PlannedFrom } = {},
): Promise<{ createdIds: string[]; skipped: { reason: string; variantId: string | null; date: IsoDate }[] }> {
  if (rows.length > MAX_ROWS) throw invalid(`Make up to ${MAX_ROWS} builds at a time.`);
  const container = await requireContainer(ctx, key, 'build:plan');
  const result = await db.transaction(async (tx) => {
    try {
      return await insertBuildBatch(tx, ctx, container, rows, options.plannedFrom ?? 'planner');
    } catch (error) {
      buildWriteError(error);
    }
  });
  return result;
}

/**
 * One statement per table for a plan, instead of a task insert, a rank lookup and an activity
 * row per build. A large plan stays inside the agent statement timeout.
 */
async function insertBuildBatch(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  rows: readonly CreateBuildsRow[],
  plannedFrom: PlannedFrom,
): Promise<{ createdIds: string[]; skipped: { reason: string; variantId: string | null; date: IsoDate }[] }> {
  const locks = await containerLocks(ctx, container, tx);
  const status = defaultStatus(await projectStatuses(tx, container.project.id));
  const skipped: { reason: string; variantId: string | null; date: IsoDate }[] = [];
  const ready: {
    variantId: string | null;
    buildDate: IsoDate;
    plannedQty: string;
    assigneeId: string | null;
    title: string | null;
    titleNote: string | null;
  }[] = [];
  for (const row of rows) {
    const plannedQty = asQty(row.plannedQty);
    if (!isIsoDate(row.buildDate))
      throw invalid(`${row.buildDate} is not a real date. Pick a valid build date.`, {
        buildDate: 'Pick a valid date.',
      });
    if (plannedQty !== '' && !QTY.test(plannedQty)) {
      skipped.push({
        reason: `${plannedQty} is not a quantity. Use a number with up to 3 decimals.`,
        variantId: row.variantId,
        date: row.buildDate,
      });
      continue;
    }
    if (plannedQty === '' || quantityToScaled(plannedQty) <= ZERO) {
      skipped.push({
        reason: 'The qty is 0, so this line plans nothing.',
        variantId: row.variantId,
        date: row.buildDate,
      });
      continue;
    }
    if (locks && isLocked(locks, row.buildDate, { goesToJob: false })) {
      skipped.push({
        reason: `${dayText(row.buildDate)} is in a closed month.`,
        variantId: row.variantId,
        date: row.buildDate,
      });
      continue;
    }
    ready.push({
      variantId: row.variantId,
      buildDate: row.buildDate,
      plannedQty,
      assigneeId: row.assigneeId ?? null,
      title: row.title ?? null,
      titleNote: row.titleNote ?? null,
    });
  }
  if (ready.length === 0) return { createdIds: [], skipped };

  const variantIds = [...new Set(ready.flatMap((row) => (row.variantId ? [row.variantId] : [])))];
  if (variantIds.length > 0 && !container.programId) throw invalid('Builds in a project have no variant.');
  const variantRows = variantIds.length
    ? await tx
        .select({ id: programVariants.id, name: programVariants.name, sku: programVariants.sku })
        .from(programVariants)
        .where(
          and(
            inArray(programVariants.id, variantIds),
            eq(programVariants.programId, container.programId!),
            isNull(programVariants.deletedAt),
          ),
        )
    : [];
  const variants = new Map(variantRows.map((row) => [row.id, row]));
  for (const id of variantIds) {
    if (!variants.has(id))
      throw invalid('That variant is not part of this program.', {
        variantId: 'Pick a variant of this program.',
      });
  }
  const assigneeIds = [...new Set(ready.flatMap((row) => (row.assigneeId ? [row.assigneeId] : [])))];
  const members = new Set(await filterOrgMembers(ctx, assigneeIds, tx));
  for (const id of assigneeIds) {
    if (!members.has(id)) throw invalid('That person is not in this workspace.');
  }

  const titles = ready.map((row) => {
    const variant = row.variantId ? variants.get(row.variantId) : undefined;
    const title = titleWithNote(
      cleanText(row.title),
      cleanText(row.titleNote),
      container.settings?.buildTitlePattern,
      {
        variant: variant?.name ?? null,
        date: row.buildDate,
        qty: row.plannedQty,
        program: container.project.key,
        sku: variant?.sku ?? null,
      },
    );
    if (title.length > 500)
      throw invalid('Build titles can be up to 500 characters. Shorten the title or the title pattern.', {
        title: 'Too long.',
      });
    return title;
  });

  const seq = await tx.execute(
    sql`update pm.projects set task_seq = task_seq + ${ready.length} where id = ${container.project.id}::uuid returning task_seq`,
  );
  const taskSeq = Number((seq as unknown as { rows: { task_seq: number | string }[] }).rows[0]?.task_seq);
  if (!Number.isInteger(taskSeq)) throw notFound('That project');
  const firstNumber = taskSeq - ready.length + 1;
  const [last] = await tx
    .select({ position: tasks.position })
    .from(tasks)
    .where(and(eq(tasks.projectId, container.project.id), isNull(tasks.parentTaskId)))
    .orderBy(sql`${tasks.position} COLLATE "C" desc`)
    .limit(1);
  let positions: string[];
  try {
    positions = ranksBetween(ready.length, last?.position ?? null, null);
  } catch (error) {
    if (isDomainError(error)) throw error;
    throw invalid('A task in this program has an order key new builds cannot follow. Contact support.');
  }
  const reporterId = ctx.actorKind === 'user' || ctx.actorKind === 'integration' ? ctx.userId : null;
  const closed = status.category === 'done' || status.category === 'cancelled';
  const inserted = await tx
    .insert(tasks)
    .values(
      ready.map((row, index) => ({
        orgId: ctx.orgId,
        projectId: container.project.id,
        kind: 'build' as const,
        number: firstNumber + index,
        title: titles[index]!,
        statusId: status.id,
        priority: 'none' as const,
        assigneeId: row.assigneeId,
        reporterId,
        startDate: row.buildDate,
        dueDate: row.buildDate,
        position: positions[index]!,
        customFields: {},
        completedAt: closed ? new Date() : null,
        createdBy: reporterId,
      })),
    )
    .returning({ id: tasks.id, number: tasks.number });
  const idOf = new Map(inserted.map((row) => [row.number, row.id]));
  const taskIds = ready.map((_, index) => {
    const id = idOf.get(firstNumber + index);
    if (!id) throw invalid('Could not assign build numbers. Try again.');
    return id;
  });
  await tx.insert(builds).values(
    ready.map((row, index) => ({
      taskId: taskIds[index]!,
      orgId: ctx.orgId,
      containerId: container.project.id,
      programId: container.programId,
      variantId: row.variantId,
      buildDate: row.buildDate,
      plannedQty: row.plannedQty,
      plannedFrom,
    })),
  );
  const watcherRows = ready.flatMap((row, index) => {
    const people = [reporterId, row.assigneeId].filter((id): id is string => Boolean(id));
    return [...new Set(people)].map((userId) => ({ taskId: taskIds[index]!, userId, orgId: ctx.orgId }));
  });
  if (watcherRows.length > 0) await tx.insert(watchers).values(watcherRows).onConflictDoNothing();
  await logActivity(
    tx,
    ctx,
    inserted.map((task) => ({
      verb: 'task.created',
      entityType: 'task' as const,
      entityId: task.id,
      projectId: container.project.id,
      taskId: task.id,
      after: {
        title: titles[task.number - firstNumber],
        number: task.number,
        statusId: status.id,
        kind: 'build',
      },
    })),
  );
  const createdIds = taskIds;
  if (createdIds.length > 1) {
    const dates = ready.map((row) => row.buildDate).sort();
    await logActivity(tx, ctx, {
      verb: 'build.planned',
      entityType: 'project',
      entityId: container.project.id,
      projectId: container.project.id,
      after: { count: createdIds.length, from: dates[0] ?? null, to: dates.at(-1) ?? null },
    });
  }
  return { createdIds, skipped };
}

/** Undo for planner and import creates: removes builds that still have no output, time or comments. */
export async function undoCreateBuilds(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<{ removed: number; kept: number }> {
  const unique = [...new Set(ids)].slice(0, MAX_ROWS);
  if (unique.length === 0) return { removed: 0, kept: 0 };
  let removed = 0;
  await db.transaction(async (tx) => {
    const list = sql.join(
      unique.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const result = await tx.execute(
      sql`select t.id::text as id, t.project_id::text as project_id from pm.tasks t
           where t.org_id = ${ctx.orgId}::uuid and t.id in (${list}) and t.kind = 'build' and t.deleted_at is null
             and not exists (select 1 from pm.build_output o where o.build_id = t.id and o.deleted_at is null)
             and not exists (select 1 from pm.time_entries te where te.task_id = t.id and te.deleted_at is null)
             and not exists (select 1 from pm.comments c where c.task_id = t.id and c.deleted_at is null)`,
    );
    const rows = (result as unknown as { rows: { id: string; project_id: string }[] }).rows;
    const checked = new Set<string>();
    for (const row of rows) {
      if (!checked.has(row.project_id)) {
        await requireContainer(ctx, row.project_id, 'build:plan', tx);
        checked.add(row.project_id);
      }
    }
    if (rows.length > 0) {
      const removeList = sql.join(
        rows.map((row) => sql`${row.id}::uuid`),
        sql`, `,
      );
      await tx.execute(
        sql`update pm.tasks set deleted_at = now(), updated_at = now() where id in (${removeList})`,
      );
      for (const projectId of checked) {
        await logActivity(tx, ctx, {
          verb: 'build.updated',
          entityType: 'project',
          entityId: projectId,
          projectId,
          after: { undone: rows.filter((r) => r.project_id === projectId).length },
        });
      }
    }
    removed = rows.length;
  });
  return { removed, kept: unique.length - removed };
}

// --- Update ----------------------------------------------------------------------------------------

export interface UpdateBuildPatch {
  readonly variantId?: string | null;
  readonly buildDate?: IsoDate;
  readonly plannedQty?: string;
  readonly priorQty?: string;
  readonly rateOverride?: string | null;
  readonly rateOverrideReason?: string | null;
  readonly title?: string;
  readonly assigneeId?: string | null;
}

async function hasLockedOutput(tx: Executor, buildId: string, locks: ProgramLocks | null): Promise<boolean> {
  if (!locks) return false;
  const result = await tx.execute(
    sql`select work_date::text as work_date, posting from pm.build_output where build_id = ${buildId}::uuid and deleted_at is null`,
  );
  return (result as unknown as { rows: { work_date: string; posting: string }[] }).rows.some((row) =>
    isLocked(locks, row.work_date, {
      goesToJob: row.posting === 'program_job' || row.posting === 'build_job',
    }),
  );
}

const LOCKED_OUTPUT_EDIT = 'This build has output in a closed month. Make a new build instead.';

export async function updateBuild(
  ctx: DomainContext,
  taskId: string,
  patch: UpdateBuildPatch,
  expectedVersion: number | null = null,
): Promise<BuildDTO> {
  const { container, build } = await containerOfTask(ctx, taskId, 'build:plan');
  await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    const [current] = await tx.select().from(builds).where(eq(builds.taskId, taskId)).for('update');
    if (!current) throw notFound('That build');
    if (expectedVersion !== null && current.version !== expectedVersion) throw versionConflict();
    const locks = await containerLocks(ctx, container, tx);
    const set: Partial<typeof builds.$inferInsert> = {};
    const entries: { field: string; before: unknown; after: unknown; money?: boolean }[] = [];
    let reprice = false;
    if (patch.variantId !== undefined && patch.variantId !== current.variantId) {
      if (!container.programId) throw invalid('Builds in a project have no variant.');
      if (patch.variantId) {
        const [variant] = await tx
          .select({ id: programVariants.id })
          .from(programVariants)
          .where(
            and(
              eq(programVariants.id, patch.variantId),
              eq(programVariants.programId, container.programId),
              isNull(programVariants.deletedAt),
            ),
          );
        if (!variant)
          throw invalid('That variant is not part of this program.', {
            variantId: 'Pick a variant of this program.',
          });
      }
      if (await hasLockedOutput(tx, taskId, locks)) throw locked(LOCKED_OUTPUT_EDIT);
      set.variantId = patch.variantId;
      entries.push({ field: 'variant', before: current.variantId, after: patch.variantId });
      reprice = true;
    }
    if (patch.rateOverride !== undefined) {
      const next = patch.rateOverride ? patch.rateOverride.replace(/[$,\s]/g, '') : null;
      if (next) {
        const problem = buildRateProblem(next);
        if (problem) throw invalid(problem, { rateOverride: problem });
      }
      if ((next ?? null) !== (current.rateOverride ?? null)) {
        if (await hasLockedOutput(tx, taskId, locks)) throw locked(LOCKED_OUTPUT_EDIT);
        set.rateOverride = next;
        set.rateOverrideReason = next
          ? (patch.rateOverrideReason ?? current.rateOverrideReason ?? null)
          : null;
        entries.push({ field: 'rate_override', before: current.rateOverride, after: next, money: true });
        reprice = true;
      }
    } else if (patch.rateOverrideReason !== undefined && current.rateOverride) {
      set.rateOverrideReason = patch.rateOverrideReason;
    }
    if (patch.plannedQty !== undefined && patch.plannedQty !== current.plannedQty) {
      assertQty(patch.plannedQty);
      set.plannedQty = patch.plannedQty;
      entries.push({ field: 'planned_qty', before: current.plannedQty, after: patch.plannedQty });
    }
    if (patch.priorQty !== undefined) {
      assertQty(patch.priorQty, 'priorQty');
      if (
        !current.programId ||
        current.programId !== container.programId ||
        current.splitFromId ||
        current.firstFinishedOn ||
        quantityToScaled(current.builtQty) > ZERO
      )
        throw invalid('Prior production can only change during setup.');
      if (locks) assertOpen(locks, current.buildDate, { goesToJob: false });
      const setup = await tx.execute(sql`select 1 from pm.tasks t join pm.statuses s on s.id=t.status_id
        where t.id=${taskId}::uuid and t.org_id=${ctx.orgId}::uuid and t.deleted_at is null and s.category='todo'
        and not exists(select 1 from pm.build_output o where o.build_id=t.id) for update of t`);
      if (!setup.rows.length) throw invalid('Prior production can only change before work starts.');
      set.priorQty = patch.priorQty;
      entries.push({ field: 'prior_qty', before: current.priorQty, after: patch.priorQty });
    }
    if (
      quantityToScaled(set.priorQty ?? current.priorQty) >
      quantityToScaled(set.plannedQty ?? current.plannedQty)
    )
      throw invalid('Prior production cannot exceed the order quantity.');
    const taskSet: Partial<typeof tasks.$inferInsert> = {};
    if (patch.buildDate !== undefined && patch.buildDate !== current.buildDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.buildDate))
        throw invalid('Pick a valid build date.', { buildDate: 'Pick a valid date.' });
      if (locks) {
        assertOpen(locks, current.buildDate, { goesToJob: false });
        assertOpen(locks, patch.buildDate, { goesToJob: false });
      }
      set.buildDate = patch.buildDate;
      taskSet.startDate = patch.buildDate;
      taskSet.dueDate = patch.buildDate;
      entries.push({ field: 'build_date', before: current.buildDate, after: patch.buildDate });
    }
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (!title) throw invalid('Give the build a name.', { title: 'Give the build a name.' });
      taskSet.title = title.slice(0, 500);
    }
    if (patch.assigneeId !== undefined) taskSet.assigneeId = patch.assigneeId;
    if (Object.keys(set).length > 0) {
      await tx
        .update(builds)
        .set({ ...set, version: sql`${builds.version} + 1`, updatedAt: new Date() })
        .where(eq(builds.taskId, taskId));
    }
    if (Object.keys(taskSet).length > 0)
      await tx
        .update(tasks)
        .set({ ...taskSet, updatedAt: new Date() })
        .where(eq(tasks.id, taskId));
    let repriced = 0;
    if (reprice)
      repriced = await restampOutput(tx, ctx, {
        containerId: container.project.id,
        programId: container.programId,
        locks,
        buildIds: [taskId],
      });
    if (container.programId && (reprice || set.buildDate)) {
      const months = await outputMonths(tx, taskId);
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        months: [...months, monthOf(current.buildDate)],
      });
    }
    for (const entry of entries) {
      await logActivity(tx, ctx, {
        verb: entry.field === 'rate_override' ? 'build.rate_override_set' : 'build.updated',
        entityType: 'task',
        entityId: taskId,
        projectId: container.project.id,
        taskId,
        field: entry.field,
        before: entry.money ? { money: { rateOverride: entry.before } } : entry.before,
        after: entry.money ? { money: { rateOverride: entry.after }, repriced } : entry.after,
      });
    }
    if (repriced > 0) {
      await logActivity(tx, ctx, {
        verb: 'build.repriced',
        entityType: 'task',
        entityId: taskId,
        projectId: container.project.id,
        taskId,
        after: { rows: repriced },
      });
    }
    await emitProgramChanged(tx, ctx, container.programId);
  });
  void build;
  return getBuild(ctx, taskId);
}

async function outputMonths(tx: Executor, buildId: string): Promise<string[]> {
  const result = await tx.execute(
    sql`select distinct to_char(work_date, 'YYYY-MM') as month from pm.build_output where build_id = ${buildId}::uuid`,
  );
  return (result as unknown as { rows: { month: string }[] }).rows.map((row) => row.month);
}

// --- Move, split, close short, duplicate, copy, cancel ---------------------------------------------

export async function moveBuild(
  ctx: DomainContext,
  taskId: string,
  input: { readonly toContainerKey: string; readonly variantId?: string | null },
): Promise<BuildDTO> {
  const { container: source } = await containerOfTask(ctx, taskId, 'build:plan');
  const target = await requireContainer(ctx, input.toContainerKey, 'build:plan');
  if (target.project.id === source.project.id) {
    if (input.variantId !== undefined) return updateBuild(ctx, taskId, { variantId: input.variantId });
    return getBuild(ctx, taskId);
  }
  await db.transaction(async (tx) => {
    await lockSettings(
      tx,
      [source.programId, target.programId].filter((id): id is string => Boolean(id)),
      'update',
    );
    const [current] = await tx.select().from(builds).where(eq(builds.taskId, taskId)).for('update');
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
    if (!current || !task) throw notFound('That build');
    const sourceLocks = await containerLocks(ctx, source, tx);
    const targetLocks = await containerLocks(ctx, target, tx);
    if (await hasLockedOutput(tx, taskId, sourceLocks))
      throw locked('This build has output in a closed month. Copy it instead.');
    if (targetLocks) assertOpen(targetLocks, current.buildDate, { goesToJob: false });
    let variantId: string | null = null;
    if (input.variantId && target.programId) {
      const [variant] = await tx
        .select({ id: programVariants.id })
        .from(programVariants)
        .where(
          and(
            eq(programVariants.id, input.variantId),
            eq(programVariants.programId, target.programId),
            isNull(programVariants.deletedAt),
          ),
        );
      if (!variant)
        throw invalid('That variant is not part of the program you picked.', {
          variantId: 'Pick a variant of that program.',
        });
      variantId = variant.id;
    }
    const [sourceStatuses, targetStatuses] = await Promise.all([
      projectStatuses(tx, source.project.id),
      projectStatuses(tx, target.project.id),
    ]);
    const category = sourceStatuses.find((s) => s.id === task.statusId)?.category ?? 'todo';
    const statusId = (targetStatuses.find((s) => s.category === category) ?? defaultStatus(targetStatuses))
      .id;
    const number = await nextTaskNumber(tx, target.project.id);
    await tx.execute(sql`select set_config('pm.build_move', 'on', true)`);
    await tx
      .update(tasks)
      .set({
        projectId: target.project.id,
        number,
        statusId,
        sectionId: null,
        milestoneId: null,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));
    await tx
      .update(builds)
      .set({
        containerId: target.project.id,
        programId: target.programId,
        variantId,
        scheduleId: null,
        version: sql`${builds.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(builds.taskId, taskId));
    await tx.execute(sql`select set_config('pm.build_move', 'off', true)`);
    await tx.execute(
      sql`update pm.build_output set container_id = ${target.project.id}::uuid, program_id = ${target.programId}::uuid, variant_id = ${variantId}::uuid, updated_at = now() where build_id = ${taskId}::uuid and deleted_at is null`,
    );
    await tx.execute(
      sql`update pm.time_entries set project_id = ${target.project.id}::uuid where task_id = ${taskId}::uuid`,
    );
    await tx.execute(
      sql`update pm.comments set project_id = ${target.project.id}::uuid where task_id = ${taskId}::uuid`,
    );
    await tx.execute(
      sql`update pm.attachments set project_id = ${target.project.id}::uuid where task_id = ${taskId}::uuid`,
    );
    await restampOutput(tx, ctx, {
      containerId: target.project.id,
      programId: target.programId,
      locks: targetLocks,
      buildIds: [taskId],
    });
    const months = await outputMonths(tx, taskId);
    await refreshLedgerFor(tx, ctx, {
      programIds: [source.programId, target.programId],
      months: [...months, monthOf(current.buildDate)],
    });
    const before = { projectId: source.project.id, key: taskKey(source.project.key, task.number) };
    const after = { projectId: target.project.id, key: taskKey(target.project.key, number) };
    await logActivity(tx, ctx, [
      {
        verb: 'build.moved',
        entityType: 'task',
        entityId: taskId,
        projectId: source.project.id,
        taskId,
        before,
        after,
      },
      {
        verb: 'build.moved',
        entityType: 'task',
        entityId: taskId,
        projectId: target.project.id,
        taskId,
        before,
        after,
      },
    ]);
    await emitProgramChanged(tx, ctx, source.programId);
    await emitProgramChanged(tx, ctx, target.programId);
  });
  return getBuild(ctx, taskId);
}

async function statusOf(
  tx: Executor,
  projectId: string,
  category: 'done' | 'cancelled' | 'todo',
): Promise<Status> {
  const list = await projectStatuses(tx, projectId);
  const status = category === 'todo' ? defaultStatus(list) : list.find((s) => s.category === category);
  if (!status)
    throw invalid(
      category === 'done'
        ? 'This program has no Done status. Add one in Settings.'
        : 'This program has no Cancelled status. Add one in Settings.',
    );
  return status;
}

/** Sets a build's status through the generic task path (so the finish trigger, ledger and automations run). */
async function setStatus(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  taskId: string,
  status: Status,
): Promise<void> {
  const { applyTaskUpdate } = await import('../tasks');
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
  if (!task || task.statusId === status.id) return;
  await applyTaskUpdate(tx, ctx, container.project, task, { statusId: status.id });
}

/** Closes one build short. The caller locks the program's settings row first (8.4). */
export async function closeShortIn(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  taskId: string,
  reason: string,
): Promise<void> {
  const text = reason.trim();
  if (!text) throw invalid('Say why the build closed short.', { reason: 'Say why the build closed short.' });
  await tx
    .update(builds)
    .set({
      closedShort: true,
      closeReason: text.slice(0, 500),
      version: sql`${builds.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(builds.taskId, taskId));
  await setStatus(tx, ctx, container, taskId, await statusOf(tx, container.project.id, 'done'));
  await logActivity(tx, ctx, {
    verb: 'build.closed_short',
    entityType: 'task',
    entityId: taskId,
    projectId: container.project.id,
    taskId,
    after: { reason: text },
  });
}

export async function closeShort(
  ctx: DomainContext,
  taskId: string,
  input: { readonly reason: string },
): Promise<BuildDTO> {
  const { container } = await containerOfTask(ctx, taskId, 'output:log');
  const { buildUnits, fireBuildTriggers } = await import('./sweep');
  const before = await buildUnits([taskId]);
  await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    await closeShortIn(tx, ctx, container, taskId, input.reason);
    if (container.programId)
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        dates: [todayInZone(container.timezone)],
      });
    await emitProgramChanged(tx, ctx, container.programId);
  });
  await fireBuildTriggers(
    ctx,
    container.programId,
    before,
    await buildUnits([taskId]),
    todayInZone(container.timezone),
  );
  return getBuild(ctx, taskId);
}

/**
 * Marks a build done with the 5.8 charge choice. `first_finished` (the default) keeps the batch
 * fee on the first finish day; `new_date` moves `first_finished_on` to today first, so the finish
 * trigger charges today. `statusId` picks a Done status when the program has more than one.
 */
export async function finishBuild(
  ctx: DomainContext,
  taskId: string,
  input: { readonly chargeOn: 'first_finished' | 'new_date'; readonly statusId?: string | null },
): Promise<BuildDTO> {
  const { container, build } = await containerOfTask(ctx, taskId, 'task:update');
  const today = todayInZone(container.timezone);
  const { buildUnits, fireBuildTriggers } = await import('./sweep');
  const before = await buildUnits([taskId]);
  await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    const list = await projectStatuses(tx, container.project.id);
    const status = input.statusId
      ? list.find((s) => s.id === input.statusId)
      : list.find((s) => s.category === 'done');
    if (!status || status.category !== 'done')
      throw invalid('Pick a Done status.', { statusId: 'Pick a Done status.' });
    const first = build.firstFinishedOn;
    if (input.chargeOn === 'new_date' && first && first < today && !build.finishedOn) {
      const locks = await containerLocks(ctx, container, tx);
      if (locks) assertOpen(locks, today, { goesToJob: false });
      await tx
        .update(builds)
        .set({ firstFinishedOn: today, version: sql`${builds.version} + 1`, updatedAt: new Date() })
        .where(eq(builds.taskId, taskId));
    }
    await setStatus(tx, ctx, container, taskId, status);
    if (container.programId)
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        dates: [today, ...(first ? [first] : [])],
      });
    await emitProgramChanged(tx, ctx, container.programId);
  });
  await fireBuildTriggers(ctx, container.programId, before, await buildUnits([taskId]), today);
  return getBuild(ctx, taskId);
}

/**
 * Moves what is left of a build to a new build on `toDate`; the original closes at its built qty.
 * The caller locks the program's settings row first (8.4).
 */
export async function splitBuildIn(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  taskId: string,
  input: { readonly qty?: string | null; readonly toDate: IsoDate },
): Promise<string> {
  const [current] = await tx.select().from(builds).where(eq(builds.taskId, taskId)).for('update');
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId));
  if (!current || !task) throw notFound('That build');
  const completed = quantityToScaled(current.builtQty) + quantityToScaled(current.priorQty);
  const left = quantityToScaled(current.plannedQty) - completed;
  const qty = input.qty ? quantityToScaled(input.qty) : left;
  if (qty <= ZERO) throw invalid('Nothing is left to move on this build.');
  const locks = await containerLocks(ctx, container, tx);
  if (locks) assertOpen(locks, input.toDate, { goesToJob: false });
  const qtyText = fromScaled(qty, 3);
  const created = await insertBuild(tx, ctx, container, {
    variantId: current.variantId,
    buildDate: input.toDate,
    plannedQty: qtyText,
    assigneeId: task.assigneeId,
    rateOverride: current.rateOverride,
    rateOverrideReason: current.rateOverrideReason,
    plannedFrom: 'split',
    splitFromId: taskId,
    // The rest stays on the same work order, so the work order counts its quantity once.
    workOrderRef: current.workOrderRef,
    customerDueOn: current.customerDueOn,
    held: current.held,
    holdReason: current.holdReason,
  });
  const newPlanned = completed;
  await tx
    .update(builds)
    // A build with nothing built is cancelled and keeps its plan (planned qty stays above 0).
    .set({
      plannedQty: newPlanned > ZERO ? fromScaled(newPlanned, 3) : current.plannedQty,
      closedShort: false,
      closeReason: `Moved ${qtyText.replace(/\.?0+$/, '')} to ${dayText(input.toDate)}`,
      version: sql`${builds.version} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(builds.taskId, taskId));
  const doneOrCancel = completed > ZERO ? 'done' : 'cancelled';
  await setStatus(tx, ctx, container, taskId, await statusOf(tx, container.project.id, doneOrCancel));
  try {
    await storeRecordLink(tx, ctx, {
      from: { type: 'pm_build', id: created.taskId },
      to: { type: 'pm_build', id: taskId },
      relation: 'created_from',
    });
  } catch {
    // The split_from_id column already records where it came from.
  }
  await logActivity(tx, ctx, {
    verb: 'build.split',
    entityType: 'task',
    entityId: taskId,
    projectId: container.project.id,
    taskId,
    after: {
      qty: qtyText,
      toDate: input.toDate,
      newBuildId: created.taskId,
      newKey: taskKey(container.project.key, created.number),
    },
  });
  return created.taskId;
}

export async function splitBuild(
  ctx: DomainContext,
  taskId: string,
  input: { readonly qty?: string | null; readonly toDate: IsoDate },
): Promise<{ newBuildId: string }> {
  const { container } = await containerOfTask(ctx, taskId, 'build:plan');
  const newBuildId = await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    const id = await splitBuildIn(tx, ctx, container, taskId, input);
    if (container.programId)
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        dates: [todayInZone(container.timezone)],
      });
    await emitProgramChanged(tx, ctx, container.programId);
    return id;
  });
  return { newBuildId };
}

/**
 * "Move the rest" for many builds at once (the close sheet): every build's remaining qty moves to
 * a new build on `toDate` in one transaction. All or none: a refusal on one build changes nothing.
 * Returns the new build ids in the order of `ids`; `undoSplitBuilds` takes them back.
 */
export async function splitBuilds(
  ctx: DomainContext,
  ids: readonly string[],
  input: { readonly toDate: IsoDate },
): Promise<{ newBuildIds: string[] }> {
  const unique = [...new Set(ids)].slice(0, MAX_ROWS);
  if (unique.length === 0) return { newBuildIds: [] };
  const first = await containerOfTask(ctx, unique[0]!, 'build:plan');
  const container = first.container;
  const newBuildIds = await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    const out: string[] = [];
    for (const id of unique) {
      const [task] = await tx
        .select({ projectId: tasks.projectId, kind: tasks.kind })
        .from(tasks)
        .where(and(eq(tasks.id, id), eq(tasks.orgId, ctx.orgId), isNull(tasks.deletedAt)));
      if (!task || task.kind !== 'build') throw notFound('That build');
      if (task.projectId !== container.project.id)
        throw invalid('Move the rest works on builds of one program at a time.');
      out.push(await splitBuildIn(tx, ctx, container, id, { toDate: input.toDate }));
    }
    if (container.programId)
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        dates: [todayInZone(container.timezone), input.toDate],
      });
    await emitProgramChanged(tx, ctx, container.programId);
    return out;
  });
  return { newBuildIds };
}

/**
 * Undo for `splitBuilds` (and one `splitBuild`): each new build goes away and the build it came
 * from opens again at its old planned qty. Refused with CONFLICT when a new build already has
 * output or time, so nothing logged is lost.
 */
export async function undoSplitBuilds(
  ctx: DomainContext,
  newBuildIds: readonly string[],
): Promise<{ reopened: number }> {
  const unique = [...new Set(newBuildIds)].slice(0, MAX_ROWS);
  if (unique.length === 0) return { reopened: 0 };
  const first = await containerOfTask(ctx, unique[0]!, 'build:plan');
  const container = first.container;
  const reopened = await db.transaction(async (tx) => {
    if (container.programId) await lockSettings(tx, [container.programId], 'update');
    let count = 0;
    const statuses = await projectStatuses(tx, container.project.id);
    for (const id of unique) {
      const [moved] = await tx
        .select()
        .from(builds)
        .where(and(eq(builds.taskId, id), eq(builds.containerId, container.project.id)))
        .for('update');
      if (!moved?.splitFromId) throw notFound('That moved build');
      const used = await tx.execute(
        sql`select (exists (select 1 from pm.build_output o where o.build_id = ${id}::uuid and o.deleted_at is null)
                 or exists (select 1 from pm.time_entries te where te.task_id = ${id}::uuid and te.deleted_at is null)) as used`,
      );
      if ((used as unknown as { rows: { used: boolean }[] }).rows[0]?.used)
        throw conflict('A moved build already has output or time. Remove that first.');
      const [original] = await tx
        .select()
        .from(builds)
        .where(eq(builds.taskId, moved.splitFromId))
        .for('update');
      const [originalTask] = await tx.select().from(tasks).where(eq(tasks.id, moved.splitFromId));
      if (!original || !originalTask || originalTask.deletedAt) throw notFound('The build it came from');
      const built = quantityToScaled(original.builtQty) + quantityToScaled(original.priorQty);
      // A build with output kept planned = built when it closed; one with none kept its plan.
      const planned =
        built > ZERO ? fromScaled(built + quantityToScaled(moved.plannedQty), 3) : original.plannedQty;
      await tx
        .update(builds)
        .set({
          plannedQty: planned,
          closedShort: false,
          closeReason: null,
          version: sql`${builds.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(builds.taskId, original.taskId));
      const open =
        built > ZERO
          ? (statuses.find((s) => s.category === 'in_progress') ?? defaultStatus(statuses))
          : defaultStatus(statuses);
      if (open) await setStatus(tx, ctx, container, original.taskId, open);
      await tx.update(tasks).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(tasks.id, id));
      await logActivity(tx, ctx, {
        verb: 'build.updated',
        entityType: 'task',
        entityId: original.taskId,
        projectId: container.project.id,
        taskId: original.taskId,
        field: 'planned_qty',
        before: { plannedQty: original.plannedQty },
        after: { plannedQty: planned, undone: 'split' },
      });
      count += 1;
    }
    if (container.programId)
      await refreshLedgerFor(tx, ctx, {
        programIds: [container.programId],
        dates: [todayInZone(container.timezone)],
      });
    await emitProgramChanged(tx, ctx, container.programId);
    return count;
  });
  return { reopened };
}

export async function duplicateBuild(
  ctx: DomainContext,
  taskId: string,
  input: { readonly to: 'here' | 'tomorrow' | 'next_scheduled' | IsoDate },
): Promise<BuildDTO> {
  const { container, build } = await containerOfTask(ctx, taskId, 'build:plan');
  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
  if (!task) throw notFound('That build');
  let date = build.buildDate;
  if (input.to === 'tomorrow') date = addDays(todayInZone(container.timezone), 1);
  else if (input.to === 'next_scheduled' && container.programId) {
    const calendar = await calendarFor(db, ctx, container.project, container.settings ?? undefined);
    date = nextWorkDay(calendar, build.buildDate);
  } else if (input.to !== 'here' && /^\d{4}-\d{2}-\d{2}$/.test(input.to)) date = input.to;
  const created = await db.transaction(async (tx) => {
    const locks = await containerLocks(ctx, container, tx);
    if (locks) assertOpen(locks, date, { goesToJob: false });
    return insertBuild(tx, ctx, container, {
      variantId: build.variantId,
      buildDate: date,
      plannedQty: build.plannedQty,
      assigneeId: task.assigneeId,
      rateOverride: build.rateOverride,
      rateOverrideReason: build.rateOverrideReason,
      title: input.to === 'here' ? `${task.title} (copy)` : null,
      plannedFrom: 'manual',
    });
  });
  return getBuild(ctx, created.taskId);
}

/** Copies the builds of one day to other days, with planned qty or what was built. */
export async function copyDay(
  ctx: DomainContext,
  key: string,
  input: {
    readonly fromDate: IsoDate;
    readonly toDates: readonly IsoDate[];
    readonly mode: 'planned' | 'built';
  },
): Promise<{ createdIds: string[] }> {
  const container = await requireContainer(ctx, key, 'build:plan');
  const result = await db.execute(
    sql`select b.variant_id::text as variant_id, b.planned_qty::text as planned_qty, b.built_qty::text as built_qty, t.assignee_id::text as assignee_id
          from pm.builds b join pm.tasks t on t.id = b.task_id join pm.statuses s on s.id = t.status_id
         where b.container_id = ${container.project.id}::uuid and t.deleted_at is null and b.build_date = ${input.fromDate}::date and s.category <> 'cancelled'
         order by t.position`,
  );
  const source = (
    result as unknown as {
      rows: {
        variant_id: string | null;
        planned_qty: string;
        built_qty: string;
        assignee_id: string | null;
      }[];
    }
  ).rows;
  const rows: CreateBuildsRow[] = [];
  for (const date of [...new Set(input.toDates)].slice(0, 31)) {
    for (const row of source) {
      const qty = input.mode === 'built' ? row.built_qty : row.planned_qty;
      if (quantityToScaled(qty) <= ZERO) continue;
      rows.push({ variantId: row.variant_id, buildDate: date, plannedQty: qty, assigneeId: row.assignee_id });
    }
  }
  const created = await createBuilds(ctx, key, rows, { plannedFrom: 'planner' });
  return { createdIds: created.createdIds };
}

/**
 * Cancels builds: no batch fee (A7), and their logged output stops counting (output sheet, ledger
 * inputs, Pulse) while it stays stored, so a restore brings it back. Refused when that output sits
 * on a locked day.
 */
export async function cancelBuilds(ctx: DomainContext, ids: readonly string[]): Promise<{ changed: number }> {
  return changeBuildStatus(ctx, ids, 'cancelled');
}

/** Brings cancelled builds back to the first to do status. */
export async function restoreBuilds(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<{ changed: number }> {
  return changeBuildStatus(ctx, ids, 'todo');
}

async function changeBuildStatus(
  ctx: DomainContext,
  ids: readonly string[],
  category: 'cancelled' | 'todo',
): Promise<{ changed: number }> {
  const unique = [...new Set(ids)].slice(0, MAX_ROWS);
  if (unique.length === 0) return { changed: 0 };
  let changed = 0;
  // One read for the whole batch. The old path loaded each task, updated it, and recomputed the
  // ledger, so 20 cancels timed out while 5 fit.
  const list = sql.join(
    unique.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const loaded = await db.execute(
    sql`select t.id::text as id, t.project_id::text as project_id, t.status_id::text as status_id, s.category as category,
               b.finished_on::text as finished_on, b.build_date::text as build_date
          from pm.tasks t
          join pm.builds b on b.task_id = t.id
          join pm.statuses s on s.id = t.status_id
         where t.org_id = ${ctx.orgId}::uuid and t.id in (${list}) and t.deleted_at is null and t.kind = 'build'`,
  );
  const rows = (
    loaded as unknown as {
      rows: {
        id: string;
        project_id: string;
        status_id: string;
        category: string;
        finished_on: string | null;
        build_date: string | null;
      }[];
    }
  ).rows;
  const groups = new Map<string, typeof rows>();
  for (const row of rows) groups.set(row.project_id, [...(groups.get(row.project_id) ?? []), row]);
  for (const [projectId, group] of groups) {
    const container = await requireContainer(ctx, projectId, 'build:plan');
    await db.transaction(async (tx) => {
      try {
        const status = await statusOf(tx, projectId, category);
        const moving = group.filter((row) => {
          if (row.status_id === status.id) return false;
          if (category === 'todo' && row.category !== 'cancelled') return false;
          if (category === 'cancelled' && row.category === 'cancelled') return false;
          return true;
        });
        if (moving.length === 0) return;
        // Their output leaves (or rejoins) every count, so its days must be open.
        const outputMonths = await cancelOutputMonths(
          tx,
          await containerLocks(ctx, container, tx),
          moving.map((row) => row.id),
        );
        const idsSql = sql.join(
          moving.map((row) => sql`${row.id}::uuid`),
          sql`, `,
        );
        await tx.execute(
          sql`update pm.tasks set status_id = ${status.id}::uuid,
                 completed_at = case when ${category} = 'cancelled' then coalesce(completed_at, now()) else null end,
                 updated_at = now()
               where id in (${idsSql})`,
        );
        await logActivity(
          tx,
          ctx,
          moving.map((row) => ({
            verb: 'task.updated',
            entityType: 'task' as const,
            entityId: row.id,
            projectId,
            taskId: row.id,
            field: 'status',
            before: row.status_id,
            after: status.id,
            meta: { toName: status.name, toCategory: status.category },
          })),
        );
        if (container.programId) {
          const months = new Set<string>([monthOf(todayInZone(container.timezone)), ...outputMonths]);
          for (const row of moving) {
            if (row.finished_on) months.add(monthOf(row.finished_on.slice(0, 10)));
            if (row.build_date) months.add(monthOf(row.build_date.slice(0, 10)));
          }
          await refreshLedgerFor(tx, ctx, { programIds: [container.programId], months: [...months] });
          await emitProgramChanged(tx, ctx, container.programId);
        }
        changed += moving.length;
      } catch (error) {
        buildWriteError(error, 'status');
      }
    });
  }
  return { changed };
}

// --- Notifications ---------------------------------------------------------------------------------

/** One summary notification for generated builds assigned to a person. */
export async function notifyGenerated(
  tx: Executor,
  ctx: DomainContext,
  container: BuildContainer,
  byAssignee: ReadonlyMap<string, number>,
): Promise<void> {
  for (const [userId, count] of byAssignee) {
    if (count === 0) continue;
    await notify(tx, ctx, {
      recipients: [userId],
      kind: 'assigned',
      title: `${count} ${container.project.key} ${count === 1 ? 'build was' : 'builds were'} planned for you`,
      url: routes.programBuilds(container.project.key),
      projectId: container.project.id,
    });
  }
}

/** Per unit revenue a qty would earn at a price (for previews). */
export function previewCents(qty: string, unitPrice: string): string {
  return mulQuantityPrice(qty, unitPrice).toString();
}

export { seesMoney };
