/**
 * Jobs (SPEC 5.2): CRUD, numbering, status changes, copy, archive, soft delete and restore,
 * dated prices and links to sibling records. List and detail DTOs carry the cached rollup
 * (`job_stats`) with the status reasons rendered for the reader.
 */
import { providerFor } from '@kitstak/capabilities/registry';
import 'server-only';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { edgesToJob, programsReady } from '@/server/integrations/programs';
import {
  activity,
  clients,
  jobLinks,
  jobPlanLines,
  jobPlans,
  jobPrices,
  jobStats,
  jobTypes,
  jobs,
  sites,
  type UsualCrewLine,
} from '@/server/db/schema';
import { appUrls } from '@/server/env';
import { orgSiblingLevels, type ModuleFlags } from '@/server/entitlements';
import { conflict, invalid, notFound } from '@/server/errors';
import { appOfTarget, SIBLING_APP_NAMES } from '@/features/integrations/types';
import {
  PULSE_STATUSES,
  type ConfidenceValue,
  type JobKindValue,
  type JobModeValue,
  type JobStatusValue,
  type LinkTargetType,
  type MaterialMethodValue,
  type PartsOwnerValue,
  type PricingModelValue,
  type PulseStatus,
  type RevenueSourceValue,
  type StreamSource,
} from '@/lib/constants';
import { NEXT_STEP_LABELS, riskHeadline, riskSentence, type NextStep, type RiskRule } from '@/lib/profit';
import type {
  DeletedJobDTO,
  JobDetailDTO,
  JobDTO,
  JobLinkDTO,
  JobListFilters,
  JobListItemDTO,
  JobPriceDTO,
  JobProgramTagDTO,
  JobStatsDTO,
  RiskReasonDTO,
} from '@/lib/types';
import {
  assertVersion,
  cleanText,
  defined,
  diff,
  hideUnless,
  inTx,
  iso,
  isoRequired,
  isUuid,
  moneyOut,
  monthYear,
  rows,
  singular,
  todayInZone,
  type DomainContext,
} from './_shared';
import { restoreRow, softDeleteRow } from './_crud';
import { mayPulse, requirePulse, type PulseAccess } from './access';
import { logActivity } from './activity';
import {
  assertClientNameNotLookAlike,
  type ClientGuardOptions,
  ensureClientByName,
  getClientRow,
  getJobTypeRow,
  resolveSite,
} from './catalog';
import { getDeals } from '@/server/integrations/crm';
import { assertCrmRecordVisible, readableLinks } from '@/server/integrations/crm-viewer';
import { isLiveSharedCustomer } from '@/server/integrations/customers';
import { isWarehouseClient, warehouseClientIds } from '@/server/integrations/wms';
import { recomputeJobs } from './job-stats';
import { filterOrgMembers, getPeople } from './people';
import { loadPlans, upsertPlan, type PlanInput } from './plans';
import {
  assertOpen,
  closedMonths,
  finishWrite,
  newTouched,
  restampFixedJob,
  restampProduction,
  restampUsage,
  touchDay,
} from './recalc';
import {
  feedOf,
  jobDeleteRefused,
  jobFeed,
  jobPricesFromProgram,
  jobProgramMirrors,
  modelChangeRefused,
  programMirrorsByJob,
  workOrderRefused,
  type ProgramMirror,
} from './program-feed';
import { generalJobTypeId, loadSettings } from './settings';
import { attachProgramInTx } from './program-links';
import { dropProgramFees, releaseWarehouseBill } from './warehouse-bill';

export type JobRow = typeof jobs.$inferSelect;
type StatsRow = typeof jobStats.$inferSelect;
type Access = Pick<PulseAccess, 'seesMoney'>;

interface JoinedJob {
  job: JobRow;
  clientName: string;
  clientCode: string;
  jobTypeName: string;
  siteName: string;
  stats: StatsRow | null;
}

export function toJobDTO(row: JoinedJob, access: Access): JobDTO {
  const job = row.job;
  const money = access.seesMoney;
  return {
    id: job.id,
    number: job.number,
    name: job.name,
    clientId: job.clientId,
    clientName: row.clientName,
    clientCode: row.clientCode,
    jobTypeId: job.jobTypeId,
    jobTypeName: row.jobTypeName,
    siteId: job.siteId,
    siteName: row.siteName,
    kind: job.kind as JobKindValue,
    status: job.status as JobStatusValue,
    pricingModel: job.pricingModel as PricingModelValue,
    revenueSource: job.revenueSource as RevenueSourceValue,
    unitLabel: job.unitLabel,
    plannedUnits: job.plannedUnits,
    unitPrice: hideUnless(money, job.unitPrice),
    fixedPriceCents: moneyOut(money, job.fixedPriceCents),
    billRateCents: moneyOut(money, job.billRateCents),
    materialMethod: job.materialMethod as MaterialMethodValue,
    materialCostPerUnit: hideUnless(money, job.materialCostPerUnit),
    partsOwner: job.partsOwner as PartsOwnerValue | null,
    defaultLaborClassId: job.defaultLaborClassId,
    usualCrew: job.usualCrew ?? [],
    standardUph: job.standardUph,
    targetMarginBp: hideUnless(money, job.targetMarginBp),
    startDate: job.startDate,
    dueDate: job.dueDate,
    completedDate: job.completedDate,
    poNumber: job.poNumber,
    ownerId: job.ownerId,
    description: job.description,
    kitSku: job.kitSku,
    kitName: job.kitName,
    wmsShortage: job.wmsShortage,
    pinnedNote: job.pinnedNote,
    archivedAt: iso(job.archivedAt),
    deletedAt: iso(job.deletedAt),
    source: job.source as StreamSource,
    isSample: job.isSample,
    version: job.version,
    createdAt: isoRequired(job.createdAt),
    updatedAt: isoRequired(job.updatedAt),
    moneyHidden: !money,
  };
}

interface StoredReason {
  rule: RiskRule;
  params: Record<string, string | number | null>;
  impactCents: number | null;
  nextStep: NextStep | null;
}

/** The cached rollup as a DTO. Reasons become words here, per reader (SPEC section 3). */
export function toJobStatsDTO(stats: StatsRow | null, access: Access, unitLabel = 'unit'): JobStatsDTO {
  const money = access.seesMoney;
  const options = { seesMoney: money, unitLabel: singular(unitLabel) };
  const stored = ((stats?.riskReasons as StoredReason[] | undefined) ?? []).filter(
    (reason) => reason && typeof reason.rule === 'string',
  );
  const reasons: RiskReasonDTO[] = stored.map((reason) => ({
    rule: reason.rule,
    params: money ? (reason.params ?? {}) : {},
    impactCents: money ? (reason.impactCents ?? 0) : null,
    nextStep: reason.nextStep ?? null,
    nextStepLabel: reason.nextStep ? (NEXT_STEP_LABELS[reason.nextStep] ?? null) : null,
    text: riskSentence({ rule: reason.rule, params: reason.params ?? {} }, options),
  }));
  const needs = (stats?.needs ?? {}) as Record<string, unknown>;
  const status = (stats?.riskStatus as PulseStatus | null) ?? null;
  const first = stored[0];
  const headline = status
    ? riskHeadline(
        {
          status,
          headline: first
            ? {
                rule: first.rule,
                params: first.params ?? {},
                status,
                impactCents: BigInt(first.impactCents ?? 0),
                nextStep: (first.nextStep ?? 'review_job') as NextStep,
              }
            : null,
          summary: (needs.summary as Record<string, string | number | null>) ?? {},
        },
        options,
      )
    : '';
  const revenue = stats?.revenueCents ?? BigInt(0);
  const billed = stats?.billedCents ?? BigInt(0);
  const { summary: _summary, ...publicNeeds } = needs;
  void _summary;
  return {
    unitsGood: stats?.unitsGood ?? '0',
    unitsScrap: stats?.unitsScrap ?? '0',
    unitsRework: stats?.unitsRework ?? '0',
    hours: stats?.hours ?? '0',
    overtimeHours: stats?.overtimeHours ?? '0',
    setupHours: stats?.setupHours ?? '0',
    paceHours: stats?.paceHours ?? '0',
    evidenceDays: stats?.evidenceDays ?? 0,
    revenueCents: moneyOut(money, revenue),
    baseRevenueCents: moneyOut(money, stats?.baseRevenueCents ?? 0),
    vasRevenueCents: moneyOut(money, stats?.vasRevenueCents ?? 0),
    otherRevenueCents: moneyOut(money, stats?.otherRevenueCents ?? 0),
    billedCents: moneyOut(money, billed),
    notBilledYetCents: moneyOut(money, revenue - billed),
    laborCents: moneyOut(money, stats?.laborCents ?? 0),
    materialCents: moneyOut(money, stats?.materialCents ?? 0),
    scrapCents: moneyOut(money, stats?.scrapCents ?? 0),
    otherCents: moneyOut(money, stats?.otherCents ?? 0),
    sharedCents: moneyOut(money, stats?.sharedCents ?? 0),
    costCents: moneyOut(money, stats?.costCents ?? 0),
    profitCents: moneyOut(money, stats?.profitCents ?? 0),
    marginBp: hideUnless(money, stats?.marginBp),
    marginBeforeSharedBp: hideUnless(money, stats?.marginBeforeSharedBp),
    uph: stats?.uph ?? null,
    standardUph: stats?.standardUph ?? null,
    productivityBp: stats?.productivityBp ?? null,
    pctCompleteBp: stats?.pctCompleteBp ?? null,
    targetMarginBp: hideUnless(money, stats?.targetMarginBp),
    mode: (stats?.mode as JobModeValue | null) ?? null,
    costAtFinishCents: moneyOut(money, stats?.costAtFinishCents),
    revenueAtFinishCents: moneyOut(money, stats?.revenueAtFinishCents),
    projectedProfitCents: moneyOut(money, stats?.projectedProfitCents),
    projectedMarginBp: hideUnless(money, stats?.projectedMarginBp),
    projectedLaborHours: stats?.projectedLaborHours ?? null,
    projectedFinishDate: stats?.projectedFinishDate ?? null,
    paceUph: stats?.paceUph ?? null,
    paceWeightBp: stats?.paceWeightBp ?? null,
    confidence: (stats?.confidence as ConfidenceValue | null) ?? null,
    riskStatus: status,
    riskReasons: reasons,
    headline,
    needs: publicNeeds,
    laborMissing: Boolean(needs.laborMissing),
    firstEntryDate: stats?.firstEntryDate ?? null,
    lastEntryDate: stats?.lastEntryDate ?? null,
    entryCount: stats?.entryCount ?? 0,
    computedAt: iso(stats?.computedAt),
    moneyHidden: !money,
  };
}

const joined = (executor: Executor) =>
  executor
    .select({
      job: jobs,
      clientName: clients.name,
      clientCode: clients.code,
      jobTypeName: jobTypes.name,
      siteName: sites.name,
      stats: jobStats,
    })
    .from(jobs)
    .innerJoin(clients, eq(clients.id, jobs.clientId))
    .innerJoin(jobTypes, eq(jobTypes.id, jobs.jobTypeId))
    .innerJoin(sites, eq(sites.id, jobs.siteId))
    .leftJoin(jobStats, eq(jobStats.jobId, jobs.id));

const RISK_ORDER = sql`CASE ${jobStats.riskStatus} WHEN 'losing' THEN 0 WHEN 'at_risk' THEN 1 WHEN 'no_data' THEN 2 WHEN 'heads_up' THEN 3 WHEN 'on_track' THEN 4 ELSE 5 END`;

async function planHours(
  executor: Executor,
  orgId: string,
  jobIds: readonly string[],
): Promise<Map<string, string>> {
  if (jobIds.length === 0) return new Map();
  const plans = await executor
    .select({ jobId: jobPlans.jobId, plan: jobPlans.plan, laborHours: jobPlans.laborHours })
    .from(jobPlans)
    .where(and(eq(jobPlans.orgId, orgId), inArray(jobPlans.jobId, [...jobIds])));
  const out = new Map<string, string>();
  for (const plan of plans)
    if (plan.plan === 'budget' || !out.has(plan.jobId)) out.set(plan.jobId, plan.laborHours);
  return out;
}

/** Jobs for the Jobs page. The Open tab is the at risk list: worst status first, then lowest projected profit. */
export const listJobs = scoped(async function listJobs(
  ctx: DomainContext,
  filters: JobListFilters = {},
): Promise<JobListItemDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  // Deleted jobs are for people who may manage jobs, the same right as the Deleted jobs list.
  if (filters.includeDeleted) await requirePulse(ctx, 'job:manage');
  const where: (SQL | undefined)[] = [eq(jobs.orgId, ctx.orgId)];
  if (!filters.includeDeleted) where.push(isNull(jobs.deletedAt));
  const tab = filters.tab ?? 'all';
  if (tab === 'open') where.push(inArray(jobs.status, ['active', 'on_hold']));
  if (tab === 'completed') where.push(inArray(jobs.status, ['completed', 'cancelled']));
  if (tab === 'planned') where.push(eq(jobs.status, 'planned'));
  if (!filters.includeArchived && tab !== 'all') where.push(isNull(jobs.archivedAt));
  if (filters.status && filters.status.length > 0) where.push(inArray(jobs.status, [...filters.status]));
  if (filters.clientId) where.push(eq(jobs.clientId, filters.clientId));
  if (filters.jobTypeId) where.push(eq(jobs.jobTypeId, filters.jobTypeId));
  if (filters.siteId) where.push(eq(jobs.siteId, filters.siteId));
  if (filters.ownerId) where.push(eq(jobs.ownerId, filters.ownerId));
  const risk = (filters.risk ?? []).filter((value) => (PULSE_STATUSES as readonly string[]).includes(value));
  if (risk.length > 0) where.push(inArray(jobStats.riskStatus, risk));
  const q = cleanText(filters.q)
    ?.toLowerCase()
    .replace(/[%_\\]/g, '');
  if (q)
    where.push(
      sql`(lower(${jobs.number}) like ${`${q}%`} or lower(${jobs.name}) like ${`%${q}%`} or lower(${clients.name}) like ${`%${q}%`} or lower(coalesce(${jobs.poNumber}, '')) like ${`${q}%`})`,
    );
  if (filters.fedByProgram)
    where.push(
      sql`EXISTS (SELECT 1 FROM pulse.job_links pl WHERE pl.job_id = ${jobs.id} AND pl.target_type IN ('pm_program', 'pm_build'))`,
    );
  // Program jobs live under Programs (PULSE_PROGRAMS_SPEC 5.4), while programs can be shown.
  if (filters.programJobs === 'exclude' && (await hidesProgramJobs(ctx)))
    where.push(eq(jobs.programJob, false));
  const found = await joined(db)
    .where(and(...where))
    .orderBy(
      ...(tab === 'open'
        ? [RISK_ORDER, sql`${jobStats.projectedProfitCents} asc nulls last`, asc(jobs.dueDate)]
        : [desc(jobs.createdAt)]),
      asc(jobs.number),
    )
    .limit(Math.min(filters.limit ?? 1000, 5000));
  const hours = await planHours(
    db,
    ctx.orgId,
    found.map((row) => row.job.id),
  );
  const mirrors = await programMirrorsByJob(
    db,
    ctx,
    found.map((row) => row.job.id),
  );
  return found.map((row) => ({
    ...toJobDTO(row, access),
    stats: toJobStatsDTO(row.stats, access, row.job.unitLabel),
    planLaborHours: hours.get(row.job.id) ?? null,
    program: programTag(mirrors.get(row.job.id) ?? []),
  }));
});

/**
 * Whether lists leave program jobs out: true while programs can be shown here (`programsReady`
 * with the `read` use, cached), the same answer as the Programs page and menu, so a view only
 * Projects keeps program jobs under Programs. When Projects is locked or goes away, program jobs
 * show as normal jobs again (spec 7.5). Display only: it never gates a write.
 */
export const hidesProgramJobs = scoped(async function hidesProgramJobs(ctx: DomainContext): Promise<boolean> {
  return programsReady(ctx, 'read');
});

/**
 * Losing and at risk jobs, worst first (Home "Jobs that need you", the bridge, the wall). Program
 * jobs are left out: a program is judged by its own alerts under Programs (spec 1.7, 6).
 */
export const listJobsNeedingAttention = scoped(async function listJobsNeedingAttention(
  ctx: DomainContext,
  limit = 10,
): Promise<JobListItemDTO[]> {
  const all = await listJobs(ctx, {
    tab: 'open',
    risk: ['losing', 'at_risk', 'no_data'],
    programJobs: 'exclude',
    limit: Math.min(Math.max(limit, 1), 100),
  });
  return all;
});

/** One tracked program and the job that holds it (the `pm_program` mirrors). Empty when programs are not shown here. */
export interface ProgramJobLink {
  readonly programId: string;
  readonly key: string;
  readonly name: string;
  readonly jobId: string;
  readonly jobNumber: string;
}

/** The program jobs of the workspace by their program key, for links from month close and lists. Never money. */
export const listProgramJobLinks = scoped(async function listProgramJobLinks(
  ctx: DomainContext,
): Promise<ProgramJobLink[]> {
  await requirePulse(ctx, 'pulse:read');
  if (!(await programsReady(ctx, 'read'))) return [];
  const found = await rows<{
    program_id: string;
    key: string | null;
    name: string | null;
    job_id: string;
    number: string;
  }>(
    db,
    sql`SELECT l.target_id AS program_id, l.meta ->> 'key' AS key, l.meta ->> 'name' AS name, j.id AS job_id, j.number
          FROM pulse.job_links l JOIN pulse.jobs j ON j.id = l.job_id AND j.deleted_at IS NULL
         WHERE l.org_id = ${ctx.orgId} AND l.target_type = 'pm_program'
         ORDER BY l.meta ->> 'key'`,
  );
  return found
    .filter((row) => Boolean(row.key))
    .map((row) => ({
      programId: row.program_id,
      key: row.key as string,
      name: row.name ?? (row.key as string),
      jobId: row.job_id,
      jobNumber: row.number,
    }));
});

/** Counts per status for the filter chips on the Jobs page. */
export const countJobsByRisk = scoped(async function countJobsByRisk(
  ctx: DomainContext,
  filters: Pick<JobListFilters, 'clientId' | 'jobTypeId' | 'siteId'> = {},
): Promise<Record<PulseStatus | 'none', number>> {
  await requirePulse(ctx, 'pulse:read');
  // The same jobs as the Jobs list: program jobs live under Programs.
  const hide = await hidesProgramJobs(ctx);
  const found = await rows<{ risk: string | null; n: number }>(
    db,
    sql`SELECT st.risk_status AS risk, count(*)::int AS n FROM pulse.jobs j LEFT JOIN pulse.job_stats st ON st.job_id = j.id
         WHERE j.org_id = ${ctx.orgId} AND j.deleted_at IS NULL AND j.archived_at IS NULL AND j.status IN ('active', 'on_hold') ${hide ? sql`AND NOT j.program_job` : sql``}
           ${filters.clientId ? sql`AND j.client_id = ${filters.clientId}` : sql``} ${filters.jobTypeId ? sql`AND j.job_type_id = ${filters.jobTypeId}` : sql``}
           ${filters.siteId ? sql`AND j.site_id = ${filters.siteId}` : sql``}
         GROUP BY st.risk_status`,
  );
  const out: Record<PulseStatus | 'none', number> = {
    losing: 0,
    at_risk: 0,
    heads_up: 0,
    on_track: 0,
    no_data: 0,
    none: 0,
  };
  for (const row of found) out[(row.risk as PulseStatus | null) ?? 'none'] += row.n;
  return out;
});

/**
 * `/jobs/[ref]`: a uuid that is a job id wins, else the job number without case (SPEC 5.2).
 * Deleted jobs are found only with `includeDeleted`. That flag is for writes that already checked
 * `job:manage` (delete, restore, copy). A read goes through `getJobRowForReader`.
 */
export const getJobRow = scoped(async function getJobRow(
  ctx: DomainContext,
  ref: string,
  executor: Executor = db,
  includeDeleted = false,
): Promise<JobRow> {
  const live = includeDeleted ? undefined : isNull(jobs.deletedAt);
  if (isUuid(ref)) {
    const [row] = await executor
      .select()
      .from(jobs)
      .where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, ref), live));
    if (row) return row;
  }
  const [row] = await executor
    .select()
    .from(jobs)
    .where(and(eq(jobs.orgId, ctx.orgId), sql`lower(${jobs.number}) = ${ref.trim().toLowerCase()}`, live))
    .orderBy(sql`${jobs.deletedAt} nulls first`)
    .limit(1);
  if (!row) throw notFound('That job');
  return row;
});

/**
 * Full URL of a linked record in its own app, or null. Null when no path is stored, and null when
 * the workspace's plan no longer includes that app: the link then shows as plain words, never as
 * a link to an app the person cannot open.
 */
export function siblingLinkUrl(
  type: LinkTargetType,
  path: string | null,
  modules: Pick<ModuleFlags, 'crm' | 'wms' | 'projects'>,
  hosts: { crm: string; wms: string; projects: string } = appUrls(),
): string | null {
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  const app = type.startsWith('crm_') ? 'crm' : type.startsWith('wms_') ? 'wms' : 'projects';
  if (!modules[app]) return null;
  return `${hosts[app].replace(/\/+$/, '')}${path}`;
}

/**
 * Which sibling apps the workspace may open: full or view only (CR-4 `read`), since a link out
 * only shows the record. On any error: none, so no link is ever dead.
 */
async function linkModules(ctx: DomainContext): Promise<Pick<ModuleFlags, 'crm' | 'wms' | 'projects'>> {
  try {
    const levels = await orgSiblingLevels(
      ctx.orgId,
      [providerFor('pulse.crm.deals'), providerFor('pulse.wms.jobs'), providerFor('pulse.projects.time')],
      'read',
    );
    return { crm: levels.crm !== 'off', wms: levels.wms !== 'off', projects: levels.projects !== 'off' };
  } catch {
    return { crm: false, wms: false, projects: false };
  }
}

/**
 * Whether a program or a build bills to the job, by its edge in `core.record_links` or its mirror
 * in `pulse.job_links`, and the key to name in a refusal.
 */
async function billingProgramLabel(
  executor: Executor,
  ctx: DomainContext,
  jobId: string,
): Promise<{ linked: boolean; label: string | null }> {
  const feed = await jobFeed(executor, ctx, jobId);
  if (feed.fed) return { linked: true, label: feed.label };
  const edges = await edgesToJob(ctx, jobId);
  if (edges.length === 0) return { linked: false, label: null };
  const title = edges[0]?.title ?? null;
  return { linked: true, label: title ? (title.split(' ')[0] ?? null) : null };
}

/** The Program badge from the program and build mirrors of a job. Null when Projects does not feed it. */
function programTag(mirrors: readonly ProgramMirror[]): JobProgramTagDTO | null {
  if (mirrors.length === 0) return null;
  const feed = feedOf(mirrors);
  const program = feed.programMirror;
  const builds = mirrors.filter((mirror) => mirror.targetType === 'pm_build');
  if (program)
    return {
      kind: 'program',
      key: program.key,
      name: program.name,
      programId: program.targetId,
      buildCount: builds.length,
      path: program.path,
    };
  const first = builds[0]!;
  return {
    kind: 'builds',
    key: first.programKey ?? first.key,
    name: null,
    programId: first.programId,
    buildCount: builds.length,
    path: first.programKey ? `/programs/${encodeURIComponent(first.programKey)}` : first.path,
  };
}

type PricedJob = Pick<JobRow, 'pricingModel' | 'unitPrice' | 'fixedPriceCents'>;

/**
 * Is the price in force on the job the one the contract set? The link keeps the contract's rate
 * (`meta.contractUnitPrice` or `meta.contractFixedCents`); the job's price is its newest price.
 * A link from before those were kept counts as in force.
 */
function contractInEffect(meta: Record<string, unknown>, job: PricedJob): boolean {
  if (typeof meta.contractUnitPrice === 'string')
    return (
      job.pricingModel === 'per_unit' &&
      job.unitPrice !== null &&
      Number(job.unitPrice) === Number(meta.contractUnitPrice)
    );
  if (typeof meta.contractFixedCents === 'number')
    return (
      job.pricingModel === 'fixed' &&
      job.fixedPriceCents !== null &&
      Number(job.fixedPriceCents) === meta.contractFixedCents
    );
  return true;
}

/**
 * What the contract rate rule left on the link (wms-services.ts). Names and a day only. Set only
 * while the price in force is still the contract's: once someone types another price in Pulse,
 * or the warehouse bill prices the job, the job page stops saying the price came from the contract.
 */
function contractNote(
  meta: Record<string, unknown> | null | undefined,
  job: PricedJob | null,
): JobLinkDTO['priceFromContract'] {
  if (
    typeof meta?.contractPrice !== 'string' ||
    typeof meta.contractName !== 'string' ||
    meta.contractName === ''
  )
    return null;
  if (typeof meta.contractBilledBy === 'string' || (job && !contractInEffect(meta, job))) return null;
  return {
    contractName: meta.contractName,
    at: typeof meta.contractPriceAt === 'string' ? meta.contractPriceAt : null,
  };
}

/** The contract behind the link, for the price dialog. Null when the rule never touched this link. */
function contractOf(
  meta: Record<string, unknown> | null | undefined,
  job: PricedJob | null,
  access: Access | null,
): JobLinkDTO['contract'] {
  if (!meta || typeof meta.contractName !== 'string' || meta.contractName === '') return null;
  const billedBy =
    meta.contractBilledBy === 'tiers' || meta.contractBilledBy === 'conditions'
      ? meta.contractBilledBy
      : null;
  if (!billedBy && typeof meta.contractPrice !== 'string') return null;
  const money = access?.seesMoney ?? false;
  return {
    contractName: meta.contractName,
    inEffect: !billedBy && (job ? contractInEffect(meta, job) : true),
    billedBy,
    unitPrice:
      money && !billedBy && typeof meta.contractUnitPrice === 'string' ? meta.contractUnitPrice : null,
    fixedPriceCents:
      money && !billedBy && typeof meta.contractFixedCents === 'number' ? meta.contractFixedCents : null,
    moneyHidden: !money,
  };
}

function toLinkDTO(
  row: typeof jobLinks.$inferSelect,
  modules: Pick<ModuleFlags, 'crm' | 'wms' | 'projects'>,
  job: PricedJob | null = null,
  access: Access | null = null,
): JobLinkDTO {
  return {
    id: row.id,
    jobId: row.jobId,
    targetType: row.targetType as LinkTargetType,
    targetId: row.targetId,
    importsTime: row.importsTime,
    title: row.cachedTitle,
    status: row.cachedStatus,
    url: siblingLinkUrl(row.targetType as LinkTargetType, row.cachedUrl, modules),
    priceFromContract: contractNote(row.meta, job),
    contract: contractOf(row.meta, job, access),
  };
}

function toPriceDTO(row: typeof jobPrices.$inferSelect, access: Access): JobPriceDTO {
  const money = access.seesMoney;
  return {
    id: row.id,
    jobId: row.jobId,
    effectiveFrom: row.effectiveFrom,
    unitPrice: hideUnless(money, row.unitPrice),
    billRateCents: moneyOut(money, row.billRateCents),
    materialCostPerUnit: hideUnless(money, row.materialCostPerUnit),
    note: row.note,
    createdAt: isoRequired(row.createdAt),
  };
}

async function detail(
  ctx: DomainContext,
  jobId: string,
  access: Access,
  executor: Executor = db,
): Promise<JobDetailDTO> {
  const [row] = await joined(executor).where(and(eq(jobs.orgId, ctx.orgId), eq(jobs.id, jobId)));
  if (!row) throw notFound('That job');
  // One at a time: inside a transaction all four share one connection.
  const prices = await executor
    .select()
    .from(jobPrices)
    .where(and(eq(jobPrices.orgId, ctx.orgId), eq(jobPrices.jobId, jobId)))
    .orderBy(desc(jobPrices.effectiveFrom));
  const plans = await loadPlans(ctx, jobId, access, executor);
  const links = await readableLinks(
    ctx,
    await executor
      .select()
      .from(jobLinks)
      .where(and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.jobId, jobId)))
      .orderBy(asc(jobLinks.createdAt)),
  );
  const modules = links.length > 0 ? await linkModules(ctx) : { crm: false, wms: false, projects: false };
  const people = await getPeople(row.job.ownerId ? [row.job.ownerId] : [], executor);
  const plan = plans.budget ?? plans.quote;
  const [inherited] = await rows<{ owner: string; customer: string | null }>(
    executor,
    sql`SELECT COALESCE(cl.parts_owner, s.default_parts_owner, 'us') AS owner, cl.core_customer_id::text AS customer
          FROM pulse.clients cl LEFT JOIN pulse.settings s ON s.org_id = cl.org_id
         WHERE cl.org_id = ${ctx.orgId} AND cl.id = ${row.job.clientId}`,
  );
  const customer = inherited?.customer ?? null;
  const warehouse = customer ? isWarehouseClient(customer, await warehouseClientIds(ctx, [customer])) : false;
  return {
    ...toJobDTO(row, access),
    inheritedPartsOwner: inherited?.owner === 'client' ? 'client' : 'us',
    warehouseClient: warehouse,
    stats: toJobStatsDTO(row.stats, access, row.job.unitLabel),
    planLaborHours: plan?.laborHours ?? null,
    prices: prices.map((price) => toPriceDTO(price, access)),
    quote: plans.quote,
    budget: plans.budget,
    links: links.map((link) => toLinkDTO(link, modules, row.job, access)),
    owner: row.job.ownerId ? (people.get(row.job.ownerId) ?? null) : null,
    program: programTag(await jobProgramMirrors(executor, ctx, jobId)),
  };
}

/**
 * The one rule for deleted jobs: only a person who may manage jobs can list or read one. For
 * everyone else a deleted job is not there (NOT_FOUND), the same as a job that never was.
 */
export const seesDeletedJobs = scoped(function seesDeletedJobs(
  ctx: DomainContext,
  access: Pick<PulseAccess, 'role'>,
): boolean {
  return mayPulse(ctx, access, 'job:manage');
});

/** A job row for a reader: a deleted job is found only for a person who may manage jobs. */
export const getJobRowForReader = scoped(async function getJobRowForReader(
  ctx: DomainContext,
  ref: string,
  access?: Pick<PulseAccess, 'role'>,
  executor: Executor = db,
): Promise<JobRow> {
  const reader = access ?? (await requirePulse(ctx, 'pulse:read'));
  return getJobRow(ctx, ref, executor, seesDeletedJobs(ctx, reader));
});

export const getJob = scoped(async function getJob(ctx: DomainContext, ref: string): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'pulse:read');
  const row = await getJobRowForReader(ctx, ref, access);
  return detail(ctx, row.id, access);
});

/** One `UPDATE ... RETURNING` per try, repeated while the number is taken by an imported or warehouse coded job. */
export const nextJobNumber = scoped(async function nextJobNumber(
  tx: Executor,
  orgId: string,
): Promise<string> {
  await loadSettings(orgId, tx);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const [row] = await rows<{ seq: number; prefix: string }>(
      tx,
      sql`UPDATE pulse.settings SET job_seq = job_seq + 1 WHERE org_id = ${orgId} RETURNING job_seq AS seq, job_number_prefix AS prefix`,
    );
    if (!row) break;
    const candidate = `${row.prefix}${row.seq}`;
    const taken = await rows(
      tx,
      sql`SELECT 1 FROM pulse.jobs WHERE org_id = ${orgId} AND lower(number) = ${candidate.toLowerCase()} AND deleted_at IS NULL`,
    );
    if (taken.length === 0) return candidate;
  }
  throw conflict('Pulse could not find a free job number. Type one by hand.');
}, 1);

export interface JobLinkInput {
  targetType: LinkTargetType;
  targetId: string;
  importsTime?: boolean;
  title?: string | null;
  status?: string | null;
  /** A path into the sibling app that starts with one slash. */
  url?: string | null;
}

export interface JobInput {
  number?: string | null;
  name: string;
  clientId?: string | null;
  /** Used when `clientId` is not given: finds the client by name or makes it. */
  clientName?: string | null;
  /** Say yes to a new client whose name is close to one you have (only read when the guard is on). */
  createClient?: boolean;
  jobTypeId?: string | null;
  siteId?: string | null;
  kind?: JobKindValue;
  status?: JobStatusValue;
  pricingModel?: PricingModelValue;
  /** `wms_bill`: the job earns only its warehouse client's bill lines (SPEC 4.8). Needs a warehouse client. */
  revenueSource?: RevenueSourceValue;
  unitLabel?: string | null;
  plannedUnits?: string;
  unitPrice?: string | null;
  fixedPriceCents?: number | null;
  billRateCents?: number | null;
  materialMethod?: MaterialMethodValue;
  materialCostPerUnit?: string;
  partsOwner?: PartsOwnerValue | null;
  defaultLaborClassId?: string | null;
  usualCrew?: UsualCrewLine[];
  standardUph?: string | null;
  targetMarginBp?: number | null;
  startDate?: string | null;
  dueDate?: string | null;
  completedDate?: string | null;
  poNumber?: string | null;
  ownerId?: string | null;
  description?: string | null;
  kitSku?: string | null;
  kitName?: string | null;
  pinnedNote?: string | null;
  quote?: PlanInput | null;
  budget?: PlanInput | null;
  links?: JobLinkInput[];
  /** A KitStak program to link on save (the new job form opened from a program). */
  linkProgramId?: string | null;
  source?: StreamSource;
  sourceRef?: string | null;
  isSample?: boolean;
}

function safePath(url: string | null | undefined): string | null {
  const path = cleanText(url);
  return path && path.startsWith('/') && !path.startsWith('//') ? path : null;
}

/**
 * What a link write does: `add` writes a new link, `change` changes or removes one a job already
 * has (Count its time, unlink). Both need full access; only the words differ.
 */
export type LinkWrite = 'add' | 'change';

/**
 * Why links of these types may not be written, or null when they may (CR-4, F-127). A new link is
 * a write into the sibling app: it needs full access, whatever the picker or the file offered. A
 * view only or locked app keeps the links it has and takes no new ones. Changing a link a job has
 * (`change`: Count its time, unlink, the undo of a job file) needs its app at full access too. The
 * import check reads this to mark a row bad; `requireLinkWrite` throws it.
 */
export const linkWriteRefusal = scoped(async function linkWriteRefusal(
  ctx: DomainContext,
  targetTypes: readonly LinkTargetType[],
  write: LinkWrite = 'add',
): Promise<string | null> {
  if (targetTypes.length === 0) return null;
  const levels = await orgSiblingLevels(
    ctx.orgId,
    [providerFor('pulse.crm.deals'), providerFor('pulse.wms.jobs'), providerFor('pulse.projects.time')],
    'write',
    { recheck: true },
  );
  for (const type of targetTypes) {
    const app = appOfTarget(type);
    if (levels[app] !== 'full')
      return `${SIBLING_APP_NAMES[app]} is not active on your plan right now, so ${
        write === 'add' ? 'nothing new can be linked to it' : 'its links cannot be changed'
      }.`;
  }
  return null;
});

/**
 * Refuses new CRM deal, WMS work order, WMS client and Projects project links unless their app has
 * full access (`linkWriteRefusal`), with the same words on each path that writes one: the link
 * dialog, a new job and a job file that updates a job. The import check marks such a row bad first.
 * Program links are gated another way: `attachProgramInTx` needs `programsReady`, which asks
 * Projects for the write use. With `change` it refuses a change to a link a job has
 * (`setLinkImportsTime`, `removeJobLink`, `undoImportBatch`) the same way, keyed on the link's app.
 */
export const requireLinkWrite = scoped(async function requireLinkWrite(
  ctx: DomainContext,
  targetTypes: readonly LinkTargetType[],
  write: LinkWrite = 'add',
): Promise<void> {
  const refusal = await linkWriteRefusal(ctx, targetTypes, write);
  if (refusal) throw invalid(refusal);
});

export const insertLinks = scoped(async function insertLinks(
  tx: Executor,
  ctx: DomainContext,
  jobId: string,
  links: readonly JobLinkInput[],
): Promise<void> {
  if (links.length === 0) return;
  // Every link is checked before the first one is written, so a refusal leaves nothing behind.
  await requireLinkWrite(
    ctx,
    links.filter((link) => cleanText(link.targetId)).map((link) => link.targetType),
  );
  for (const link of links)
    if ((link.targetType === 'crm_deal' || link.targetType === 'crm_account') && cleanText(link.targetId))
      await assertCrmRecordVisible(ctx, link.targetType, link.targetId, 'links');
  const customers = links.flatMap((link) =>
    link.targetType === 'wms_client' && cleanText(link.targetId) ? [link.targetId.trim()] : [],
  );
  if (customers.length) {
    const known = await warehouseClientIds(ctx, customers, 'write');
    if (customers.some((id) => !isUuid(id) || !known?.has(id)))
      throw invalid(WMS_BILL_NEEDS_WAREHOUSE_CLIENT, { links: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
  }
  for (const link of links) {
    const targetId = cleanText(link.targetId);
    if (!targetId) continue;
    // A deleted job must not keep a work order (or a project's time) to itself: the record is
    // freed first, so it can be tied to a live job. Otherwise the link fails with "another job
    // is already linked" and the other job is one nobody can open.
    if (link.targetType === 'pm_program' || link.targetType === 'pm_build')
      throw invalid('Link a program with Link a program, so the link is checked first.');
    if (link.targetType === 'wms_work_order') {
      const billing = await billingProgramLabel(tx, ctx, jobId);
      if (billing.linked) throw conflict(workOrderRefused(billing.label));
      await tx.execute(sql`DELETE FROM pulse.job_links l USING pulse.jobs j
                            WHERE l.org_id = ${ctx.orgId} AND l.target_type = 'wms_work_order' AND l.target_id = ${targetId}
                              AND j.id = l.job_id AND j.deleted_at IS NOT NULL AND l.job_id <> ${jobId}`);
    } else if (link.targetType === 'pm_project' && link.importsTime) {
      await tx.execute(sql`UPDATE pulse.job_links l SET imports_time = false, updated_at = now() FROM pulse.jobs j
                            WHERE l.org_id = ${ctx.orgId} AND l.target_type = 'pm_project' AND l.target_id = ${targetId} AND l.imports_time
                              AND j.id = l.job_id AND j.deleted_at IS NOT NULL AND l.job_id <> ${jobId}`);
    }
    const [row] = await tx
      .insert(jobLinks)
      .values({
        orgId: ctx.orgId,
        jobId,
        targetType: link.targetType,
        targetId,
        importsTime: Boolean(link.importsTime),
        cachedTitle: cleanText(link.title),
        cachedStatus: cleanText(link.status),
        cachedUrl: safePath(link.url),
        cachedAt: new Date(),
        createdBy: ctx.userId,
      })
      .onConflictDoNothing({ target: [jobLinks.jobId, jobLinks.targetType, jobLinks.targetId] })
      .returning();
    if (row)
      await logActivity(tx, ctx, {
        verb: 'link.added',
        entityType: 'link',
        entityId: row.id,
        jobId,
        after: { targetType: row.targetType, targetId: row.targetId, importsTime: row.importsTime },
      });
  }
}, 1);

/** Said when a job is set to earn from the warehouse bill but its client is not a warehouse client. */
export const WMS_BILL_NEEDS_WAREHOUSE_CLIENT =
  "Only a warehouse client has a warehouse bill. Pick a client from the warehouse, or let revenue come from this job's price.";

/**
 * Ties a job that earns from the warehouse bill to its warehouse client (SPEC 4.8): the job's
 * client must be a warehouse client (its `core_customer_id` is the id of a client in the org's
 * warehouse, `warehouseClientIds`; a customer only Ledger or CRM made is not one), the job gets a
 * `wms_client` link to it when it has none, and no other live job may earn from the same client's
 * bill. The check holds an advisory lock per client for the rest of the transaction, because the
 * client sits on the link, so no index can say "one per client".
 *
 * Every claim needs the warehouse to say the customer is its client. The one exception is
 * `restoring`: a deleted bill job that comes back with its own warehouse link keeps its claim while
 * the warehouse cannot be read (not installed or away). A create or a switch to the warehouse bill
 * never gets it, since the same request can write the link it would trust.
 */
async function claimWarehouseBill(
  tx: Executor,
  ctx: DomainContext,
  jobId: string,
  clientId: string,
  options: { restoring?: boolean } = {},
): Promise<void> {
  const client = await getClientRow(ctx, clientId, tx, true);
  const customer = client.coreCustomerId;
  const linked = await rows<{ target_id: string }>(
    tx,
    sql`SELECT target_id FROM pulse.job_links WHERE org_id = ${ctx.orgId} AND job_id = ${jobId} AND target_type = 'wms_client'`,
  );
  const found = customer ? await warehouseClientIds(ctx, [customer]) : null;
  const known = found
    ? isWarehouseClient(customer, found)
    : options.restoring === true && linked.some((link) => link.target_id === customer);
  if (!customer || !known)
    throw invalid(WMS_BILL_NEEDS_WAREHOUSE_CLIENT, { revenueSource: WMS_BILL_NEEDS_WAREHOUSE_CLIENT });
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pulse:wms_bill:${ctx.orgId}:${customer}`}, 0))`,
  );
  const [other] = await rows<{ number: string }>(
    tx,
    sql`SELECT j.number FROM pulse.jobs j
          JOIN pulse.job_links l ON l.org_id = j.org_id AND l.job_id = j.id AND l.target_type = 'wms_client' AND l.target_id = ${customer}
         WHERE j.org_id = ${ctx.orgId} AND j.revenue_source = 'wms_bill' AND j.deleted_at IS NULL AND j.id <> ${jobId}
         LIMIT 1`,
  );
  if (other)
    throw conflict(
      `${other.number} already takes its revenue from ${client.name}'s warehouse bill. A warehouse client has one such job, so the bill is never counted twice.`,
    );
  if (linked.some((link) => link.target_id !== customer))
    throw conflict(
      'This job is linked to another warehouse client. Remove that link first, so the job earns from one bill.',
    );
  if (linked.length === 0)
    await insertLinks(tx, ctx, jobId, [
      { targetType: 'wms_client', targetId: customer, title: client.name, url: null },
    ]);
}

async function ownerOrNull(
  tx: Executor,
  ctx: DomainContext,
  ownerId: string | null | undefined,
): Promise<string | null> {
  if (!ownerId) return null;
  const ok = await filterOrgMembers(ctx, [ownerId], tx);
  if (ok.length === 0)
    throw invalid('The owner must be a member of this workspace.', {
      ownerId: 'Pick a member of this workspace.',
    });
  return ownerId;
}

/** Inserts a job with its first price row, optional plans and links, inside `tx`. Returns the row. */
export const insertJob = scoped(async function insertJob(
  tx: Executor,
  ctx: DomainContext,
  input: JobInput,
): Promise<JobRow> {
  const name = cleanText(input.name);
  if (!name) throw invalid('Give the job a name.', { name: 'Give the job a name.' });
  await loadSettings(ctx.orgId, tx);
  const client = input.clientId
    ? await getClientRow(ctx, input.clientId, tx)
    : await ensureClientByName(tx, ctx, input.clientName ?? '');
  const jobType = await getJobTypeRow(ctx, input.jobTypeId ?? (await generalJobTypeId(ctx.orgId, tx)), tx);
  const site = await resolveSite(ctx, input.siteId, tx);
  const typed = cleanText(input.number);
  const number = typed ?? (await nextJobNumber(tx, ctx.orgId));
  const status = input.status ?? 'planned';
  const pricingModel = input.pricingModel ?? (jobType.defaultPricingModel as PricingModelValue);
  if (input.startDate && input.dueDate && input.dueDate < input.startDate)
    throw invalid('The due date is before the start date.', {
      dueDate: 'The due date is before the start date.',
    });
  const completedDate = status === 'completed' ? (input.completedDate ?? todayInZone(site.timezone)) : null;
  const [row] = await tx
    .insert(jobs)
    .values({
      orgId: ctx.orgId,
      number,
      name,
      clientId: client.id,
      jobTypeId: jobType.id,
      siteId: site.id,
      kind: input.kind ?? 'one_time',
      status,
      pricingModel,
      revenueSource: input.revenueSource ?? 'pulse',
      unitLabel: cleanText(input.unitLabel) ?? jobType.unitLabel,
      plannedUnits: input.plannedUnits ?? '0',
      unitPrice: input.unitPrice ?? null,
      fixedPriceCents:
        input.fixedPriceCents === null || input.fixedPriceCents === undefined
          ? null
          : BigInt(input.fixedPriceCents),
      billRateCents: input.billRateCents ?? null,
      materialMethod: input.materialMethod ?? 'standard',
      materialCostPerUnit: input.materialCostPerUnit ?? '0',
      partsOwner: input.partsOwner ?? null,
      defaultLaborClassId: input.defaultLaborClassId ?? jobType.defaultLaborClassId,
      usualCrew: input.usualCrew ?? [],
      standardUph: input.standardUph ?? null,
      targetMarginBp: input.targetMarginBp ?? null,
      startDate: input.startDate ?? null,
      dueDate: input.dueDate ?? null,
      completedDate,
      activatedAt: status === 'active' || status === 'completed' ? new Date() : null,
      poNumber: cleanText(input.poNumber),
      ownerId: await ownerOrNull(tx, ctx, input.ownerId),
      description: cleanText(input.description),
      kitSku: cleanText(input.kitSku),
      kitName: cleanText(input.kitName),
      pinnedNote: cleanText(input.pinnedNote),
      source: input.source ?? 'manual',
      sourceRef: input.sourceRef ?? null,
      isSample: Boolean(input.isSample),
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning();
  const job = row!;
  // The first price row of a job covers every date (SPEC 5.2).
  await tx.insert(jobPrices).values({
    orgId: ctx.orgId,
    jobId: job.id,
    effectiveFrom: '0001-01-01',
    unitPrice: job.unitPrice,
    billRateCents: job.billRateCents,
    materialCostPerUnit: job.materialCostPerUnit,
    createdBy: ctx.userId,
  });
  await logActivity(tx, ctx, {
    verb: 'job.created',
    entityType: 'job',
    entityId: job.id,
    jobId: job.id,
    clientId: job.clientId,
    after: {
      number: job.number,
      name: job.name,
      status: job.status,
      clientId: job.clientId,
      jobTypeId: job.jobTypeId,
    },
  });
  if (input.quote) await upsertPlan(tx, ctx, job.id, 'quote', input.quote);
  if (input.budget) await upsertPlan(tx, ctx, job.id, 'budget', input.budget);
  if (input.links && input.links.length > 0) await insertLinks(tx, ctx, job.id, input.links);
  if (job.revenueSource === 'wms_bill') await claimWarehouseBill(tx, ctx, job.id, job.clientId);
  return job;
}, 1);

export const createJob = scoped(async function createJob(
  ctx: DomainContext,
  input: JobInput,
  options: ClientGuardOptions = {},
  /** A transaction this job joins, so a caller can make the job and mark where it came from as one. */
  executor?: Executor,
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  const account = await dealAccountFor(ctx, input);
  return inTx(async (tx) => {
    // A repeated Won form must not create a second job or a second client. Different
    // jobs on the same deal remain possible with distinct names.
    const deal = input.links?.find((link) => link.targetType === 'crm_deal')?.targetId.trim();
    if (deal) {
      await requireLinkWrite(ctx, ['crm_deal']);
      // Before the look for a job with that name, whose answer would confirm a hidden deal.
      await assertCrmRecordVisible(ctx, 'crm_deal', deal, 'links');
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${'pulse:won:' + ctx.orgId + ':' + deal},0))`,
      );
      const prior = await rows<{ id: string }>(
        tx,
        sql`select j.id from pulse.jobs j join pulse.job_links l on l.job_id=j.id and l.org_id=j.org_id
        where j.org_id=${ctx.orgId} and l.target_type='crm_deal' and l.target_id=${deal}
          and j.deleted_at is null and lower(trim(j.name))=lower(${input.name.trim()}) limit 1`,
      );
      if (prior.length)
        throw conflict(
          'This deal already has a job with that name. Open the existing job or choose a different name.',
        );
    }
    // A typed client name close to a client you have is refused, never made quietly (the wizard, the calculator).
    if (options.guardLookAlike && !input.clientId && !input.createClient)
      await assertClientNameNotLookAlike(tx, ctx, input.clientName, ['clientId', 'clientName']);
    const job = await insertJob(tx, ctx, input);
    if (account) await adoptCrmAccount(tx, ctx, job.clientId, account);
    // Opened from a program: the job and its program link are saved together or not at all.
    if (input.linkProgramId) await attachProgramInTx(tx, ctx, job.id, input.linkProgramId);
    await recomputeJobs(tx, ctx, [job.id]);
    return detail(ctx, job.id, access, tx);
  }, executor);
});

/**
 * A job made from a won deal: when the job's client carries the same name as the deal's CRM account
 * and is not tied to an account yet, the client is tied to it, so the account in CRM finds its
 * profit. Fail soft, never throws.
 */
interface DealAccount {
  readonly accountItemId: string;
  readonly accountName: string;
  readonly coreCustomerId: string | null;
}

async function dealAccountFor(ctx: DomainContext, input: JobInput): Promise<DealAccount | null> {
  const dealId = input.links?.find((link) => link.targetType === 'crm_deal')?.targetId;
  if (!dealId) return null;
  const [deal] = await getDeals(ctx, [dealId]).catch(() => []);
  const accountName = deal?.accountName?.trim().toLowerCase();
  if (!deal?.accountItemId || !accountName) return null;
  return { accountItemId: deal.accountItemId, accountName, coreCustomerId: deal.coreCustomerId };
}

async function adoptCrmAccount(
  tx: Executor,
  ctx: DomainContext,
  clientId: string,
  account: DealAccount,
): Promise<void> {
  const mine = and(eq(clients.orgId, ctx.orgId), eq(clients.id, clientId));
  const [client] = await tx
    .select({
      name: clients.name,
      crmAccountItemId: clients.crmAccountItemId,
      coreCustomerId: clients.coreCustomerId,
    })
    .from(clients)
    .where(mine)
    .limit(1);
  if (!client || client.name.trim().toLowerCase() !== account.accountName) return;
  if (!client.crmAccountItemId) {
    const [taken] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.orgId, ctx.orgId), eq(clients.crmAccountItemId, account.accountItemId)))
      .limit(1);
    if (!taken) await tx.update(clients).set({ crmAccountItemId: account.accountItemId }).where(mine);
  }
  if (!client.coreCustomerId && account.coreCustomerId) {
    const [held] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.orgId, ctx.orgId), eq(clients.coreCustomerId, account.coreCustomerId)))
      .limit(1);
    // The deal's customer is checked like a picked one (fix list F-129). Unreadable: no link, the job still saves.
    const own = held ? false : await isLiveSharedCustomer(ctx, account.coreCustomerId).catch(() => false);
    if (own) await tx.update(clients).set({ coreCustomerId: account.coreCustomerId }).where(mine);
  }
}

/**
 * The quick add row on the Jobs page and the log grid: client, job name, units, price per unit.
 * Uses the General job type, starts today, is active at once and makes the quote from the price.
 */
export const quickAddJob = scoped(async function quickAddJob(
  ctx: DomainContext,
  input: {
    clientId?: string | null;
    clientName?: string | null;
    /** Say yes to a new client whose name is close to one you have. Without it such a name is refused, never made quietly. */
    createClient?: boolean;
    name: string;
    plannedUnits?: string | null;
    unitPrice?: string | null;
    siteId?: string | null;
  },
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    // Two clients for one company split its profit in two. A close name needs a clear yes.
    if (!input.clientId && !input.createClient)
      await assertClientNameNotLookAlike(tx, ctx, input.clientName, ['clientId', 'clientName']);
    const site = await resolveSite(ctx, input.siteId, tx);
    const units = input.plannedUnits ?? '0';
    const [revenue] = await rows<{ cents: string }>(
      tx,
      sql`SELECT round(${units}::numeric * ${input.unitPrice ?? '0'}::numeric * 100)::bigint::text AS cents`,
    );
    const hasQuote = Number(units) > 0 && input.unitPrice !== null && input.unitPrice !== undefined;
    const job = await insertJob(tx, ctx, {
      name: input.name,
      clientId: input.clientId,
      clientName: input.clientName,
      siteId: site.id,
      status: 'active',
      plannedUnits: units,
      unitPrice: input.unitPrice ?? null,
      startDate: todayInZone(site.timezone),
      quote: hasQuote ? { units, revenueCents: Number(revenue?.cents ?? 0), origin: 'typed' } : null,
    });
    await recomputeJobs(tx, ctx, [job.id]);
    return detail(ctx, job.id, access, tx);
  });
});

export type JobPatch = Partial<
  Omit<
    JobInput,
    | 'clientName'
    | 'createClient'
    | 'quote'
    | 'budget'
    | 'links'
    | 'status'
    | 'unitPrice'
    | 'billRateCents'
    | 'materialCostPerUnit'
    | 'source'
    | 'sourceRef'
    | 'isSample'
    | 'completedDate'
  >
>;

/** Fields whose change moves stamps on the job's open entries (SPEC 4.17). */
const RESTAMP_FIELDS = [
  'plannedUnits',
  'fixedPriceCents',
  'pricingModel',
  'revenueSource',
  'materialMethod',
  'partsOwner',
  'siteId',
] as const;

async function touchWholeJob(tx: Executor, ctx: DomainContext, jobId: string): Promise<void> {
  const touched = newTouched();
  touched.jobIds.add(jobId);
  const days = await rows<{ site_id: string; d: string }>(
    tx,
    sql`SELECT DISTINCT site_id, to_char(work_date, 'YYYY-MM-DD') AS d FROM pulse.production_entries WHERE org_id = ${ctx.orgId} AND job_id = ${jobId}
        UNION SELECT DISTINCT site_id, to_char(work_date, 'YYYY-MM-DD') FROM pulse.vas_entries WHERE org_id = ${ctx.orgId} AND job_id = ${jobId}`,
  );
  for (const day of days) touchDay(touched, day.site_id, day.d);
  await finishWrite(tx, ctx, touched);
}

/**
 * Edits a job. Prices change through `setJobPrice` (they are dated) and status through
 * `setJobStatus`. Planned units, fixed price, pricing model, material method and parts owner
 * restamp the job's open entries in the same transaction.
 */
export const updateJob = scoped(async function updateJob(
  ctx: DomainContext,
  jobId: string,
  patch: JobPatch,
  version?: number | null,
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getJobRow(ctx, jobId, tx);
    assertVersion(before.version, version);
    if (patch.clientId) await getClientRow(ctx, patch.clientId, tx);
    if (patch.jobTypeId) await getJobTypeRow(ctx, patch.jobTypeId, tx);
    if (patch.siteId) await resolveSite(ctx, patch.siteId, tx);
    const start = patch.startDate === undefined ? before.startDate : patch.startDate;
    const due = patch.dueDate === undefined ? before.dueDate : patch.dueDate;
    if (start && due && due < start)
      throw invalid('The due date is before the start date.', {
        dueDate: 'The due date is before the start date.',
      });
    const values = defined({
      number: patch.number === undefined ? undefined : (cleanText(patch.number) ?? before.number),
      name: patch.name === undefined ? undefined : (cleanText(patch.name) ?? before.name),
      clientId: patch.clientId ?? undefined,
      jobTypeId: patch.jobTypeId ?? undefined,
      siteId: patch.siteId ?? undefined,
      kind: patch.kind,
      pricingModel: patch.pricingModel,
      revenueSource: patch.revenueSource,
      unitLabel: patch.unitLabel === undefined ? undefined : (cleanText(patch.unitLabel) ?? 'units'),
      plannedUnits: patch.plannedUnits,
      fixedPriceCents:
        patch.fixedPriceCents === undefined
          ? undefined
          : patch.fixedPriceCents === null
            ? null
            : BigInt(patch.fixedPriceCents),
      materialMethod: patch.materialMethod,
      partsOwner: patch.partsOwner,
      defaultLaborClassId: patch.defaultLaborClassId,
      usualCrew: patch.usualCrew,
      standardUph: patch.standardUph,
      targetMarginBp: patch.targetMarginBp,
      startDate: patch.startDate,
      dueDate: patch.dueDate,
      poNumber: patch.poNumber === undefined ? undefined : cleanText(patch.poNumber),
      ownerId: patch.ownerId === undefined ? undefined : await ownerOrNull(tx, ctx, patch.ownerId),
      description: patch.description === undefined ? undefined : cleanText(patch.description),
      kitSku: patch.kitSku === undefined ? undefined : cleanText(patch.kitSku),
      kitName: patch.kitName === undefined ? undefined : cleanText(patch.kitName),
      pinnedNote: patch.pinnedNote === undefined ? undefined : cleanText(patch.pinnedNote),
    });
    const change = diff(before as unknown as Record<string, unknown>, values as Record<string, unknown>);
    if (!change) return detail(ctx, before.id, access, tx);
    if ('pricingModel' in change.after && change.after.pricingModel !== 'per_unit') {
      const billing = await billingProgramLabel(tx, ctx, before.id);
      if (billing.linked) throw conflict(modelChangeRefused(billing.label));
    }
    if ('siteId' in change.after) {
      const [used] = await rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM pulse.production_entries WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL`,
      );
      if ((used?.n ?? 0) > 0)
        throw conflict(
          'This job already has work logged at its site. Copy the job to run it at another site.',
        );
    }
    const billJob = (values.revenueSource ?? before.revenueSource) === 'wms_bill';
    if (billJob && 'clientId' in change.after && before.revenueSource === 'wms_bill')
      throw conflict(
        "This job earns from its client's warehouse bill. Let revenue come from this job's price first, then change the client.",
      );
    await tx
      .update(jobs)
      .set({ ...values, version: sql`version + 1`, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(jobs.id, before.id));
    await logActivity(tx, ctx, {
      verb: 'job.updated',
      entityType: 'job',
      entityId: before.id,
      jobId: before.id,
      clientId: before.clientId,
      ...change,
    });
    if (billJob && 'revenueSource' in change.after) {
      await claimWarehouseBill(tx, ctx, before.id, values.clientId ?? before.clientId);
      await dropProgramFees(tx, ctx, before.id);
    }
    // Leaving the warehouse bill: its revenue rows go in open months (closed months keep them, 4.16).
    if ('revenueSource' in change.after && before.revenueSource === 'wms_bill')
      await releaseWarehouseBill(tx, ctx, before.id);
    if (RESTAMP_FIELDS.some((field) => field in change.after)) {
      await restampProduction(tx, ctx.orgId, sql`src.job_id = ${before.id}`);
      await restampUsage(tx, ctx.orgId, sql`src.job_id = ${before.id}`);
      await restampFixedJob(tx, ctx, before.id);
      await touchWholeJob(tx, ctx, before.id);
    } else if ('clientId' in change.after || 'jobTypeId' in change.after) {
      const touched = newTouched();
      touched.jobIds.add(before.id);
      await finishWrite(tx, ctx, touched);
    } else {
      await recomputeJobs(tx, ctx, [before.id]);
    }
    return detail(ctx, before.id, access, tx);
  });
});

const STATUS_MOVES: Readonly<Record<JobStatusValue, readonly JobStatusValue[]>> = {
  planned: ['active', 'on_hold', 'cancelled', 'completed'],
  active: ['on_hold', 'completed', 'cancelled', 'planned'],
  on_hold: ['active', 'cancelled', 'completed', 'planned'],
  completed: ['active'],
  cancelled: ['planned', 'active'],
};

/**
 * Changes a job's status. Completing stamps the completed date (today at the job's site unless
 * given) and, for a fixed price job, writes the true up; that date may not sit in a closed month.
 */
export const setJobStatus = scoped(async function setJobStatus(
  ctx: DomainContext,
  jobId: string,
  status: JobStatusValue,
  options: { completedDate?: string | null; version?: number | null } = {},
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getJobRow(ctx, jobId, tx);
    assertVersion(before.version, options.version);
    const from = before.status as JobStatusValue;
    if (from === status) return detail(ctx, before.id, access, tx);
    if (!STATUS_MOVES[from].includes(status))
      throw conflict('That status change is not allowed. Reopen the job first.');
    const site = await resolveSite(ctx, before.siteId, tx);
    const completedDate =
      status === 'completed' ? (options.completedDate ?? todayInZone(site.timezone)) : null;
    if (completedDate && before.pricingModel === 'fixed') {
      const closed = await closedMonths(tx, ctx.orgId);
      const month = `${completedDate.slice(0, 7)}-01`;
      if (closed.has(month)) throw conflict(`Reopen ${monthYear(month)} first.`);
    }
    if (from === 'completed' && before.completedDate && before.pricingModel === 'fixed') {
      const closed = await closedMonths(tx, ctx.orgId);
      const month = `${before.completedDate.slice(0, 7)}-01`;
      if (closed.has(month)) throw conflict(`Reopen ${monthYear(month)} first.`);
    }
    await tx
      .update(jobs)
      .set({
        status,
        completedDate,
        activatedAt: status === 'active' && !before.activatedAt ? new Date() : before.activatedAt,
        version: sql`version + 1`,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, before.id));
    await logActivity(tx, ctx, {
      verb: 'job.status_changed',
      entityType: 'job',
      entityId: before.id,
      jobId: before.id,
      clientId: before.clientId,
      field: 'status',
      before: { status: from, completedDate: before.completedDate },
      after: { status, completedDate },
    });
    await restampFixedJob(tx, ctx, before.id);
    const touched = newTouched();
    touched.jobIds.add(before.id);
    await finishWrite(tx, ctx, touched);
    return detail(ctx, before.id, access, tx);
  });
});

/**
 * "Log work" on a job that is not on the day yet (a link from CRM or WMS): makes it active and, when
 * its start day is later, moves the start day back to the day being logged, so it gets a row.
 */
export const startJobForDay = scoped(async function startJobForDay(
  ctx: DomainContext,
  jobId: string,
  date: string,
): Promise<JobDetailDTO> {
  await requirePulse(ctx, 'job:manage');
  const row = await getJobRow(ctx, jobId);
  if (row.status === 'completed')
    throw conflict('This job is completed. Reopen it on the job page to log more work.');
  let version = row.version;
  if (row.startDate && row.startDate > date)
    version = (await updateJob(ctx, row.id, { startDate: date }, version)).version;
  if (row.status !== 'active') return setJobStatus(ctx, row.id, 'active', { version });
  return getJob(ctx, row.id);
});

/** Bulk actions on the Jobs page: set status or owner on many jobs. Returns how many changed. */
export const bulkUpdateJobs = scoped(async function bulkUpdateJobs(
  ctx: DomainContext,
  jobIds: readonly string[],
  patch: { status?: JobStatusValue; ownerId?: string | null; archived?: boolean },
): Promise<{ changed: number; failed: { jobId: string; message: string }[] }> {
  await requirePulse(ctx, 'job:manage');
  let changed = 0;
  const failed: { jobId: string; message: string }[] = [];
  for (const jobId of [...new Set(jobIds)].slice(0, 500)) {
    try {
      if (patch.status) await setJobStatus(ctx, jobId, patch.status);
      if (patch.ownerId !== undefined) await updateJob(ctx, jobId, { ownerId: patch.ownerId });
      if (patch.archived !== undefined) await archiveJob(ctx, jobId, patch.archived);
      changed += 1;
    } catch (error) {
      failed.push({
        jobId,
        message: error instanceof Error ? error.message : 'This job could not be changed.',
      });
    }
  }
  return { changed, failed };
});

/** "Copy this job": same setup, new number, planned, no entries. Plans come along unless `withPlans` is false. */
export const duplicateJob = scoped(async function duplicateJob(
  ctx: DomainContext,
  jobId: string,
  options: {
    name?: string | null;
    withPlans?: boolean;
    startDate?: string | null;
    dueDate?: string | null;
  } = {},
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const source = await getJobRow(ctx, jobId, tx, true);
    const copy = await insertJob(tx, ctx, {
      name: cleanText(options.name) ?? `${source.name} (copy)`,
      clientId: source.clientId,
      jobTypeId: source.jobTypeId,
      siteId: source.siteId,
      kind: source.kind as JobKindValue,
      status: 'planned',
      pricingModel: source.pricingModel as PricingModelValue,
      unitLabel: source.unitLabel,
      plannedUnits: source.plannedUnits,
      unitPrice: source.unitPrice,
      fixedPriceCents: source.fixedPriceCents === null ? null : Number(source.fixedPriceCents),
      billRateCents: source.billRateCents,
      materialMethod: source.materialMethod as MaterialMethodValue,
      materialCostPerUnit: source.materialCostPerUnit,
      partsOwner: source.partsOwner as PartsOwnerValue | null,
      defaultLaborClassId: source.defaultLaborClassId,
      usualCrew: source.usualCrew,
      standardUph: source.standardUph,
      targetMarginBp: source.targetMarginBp,
      startDate: options.startDate ?? null,
      dueDate: options.dueDate ?? null,
      ownerId: source.ownerId,
      description: source.description,
      kitSku: source.kitSku,
      kitName: source.kitName,
    });
    if (options.withPlans !== false) {
      const plans = await tx
        .select()
        .from(jobPlans)
        .where(and(eq(jobPlans.orgId, ctx.orgId), eq(jobPlans.jobId, source.id)));
      for (const plan of plans.sort((a) => (a.plan === 'quote' ? -1 : 1))) {
        const lines = await tx
          .select()
          .from(jobPlanLines)
          .where(eq(jobPlanLines.planId, plan.id))
          .orderBy(asc(jobPlanLines.position));
        await upsertPlan(tx, ctx, copy.id, plan.plan as 'quote' | 'budget', {
          units: plan.units,
          revenueCents: Number(plan.revenueCents),
          laborHours: plan.laborHours,
          laborCents: Number(plan.laborCents),
          setupHours: plan.setupHours,
          setupCents: Number(plan.setupCents),
          materialCents: Number(plan.materialCents),
          otherCents: Number(plan.otherCents),
          sharedCents: plan.sharedAuto ? null : Number(plan.sharedCents),
          lines:
            lines.length > 0
              ? lines.map((line) => ({
                  category: line.category as 'revenue',
                  description: line.description,
                  quantity: line.quantity,
                  unit: line.unit as 'unit' | null,
                  unitAmount: line.unitAmount,
                  amountCents: Number(line.amountCents),
                  flex: line.flex,
                  laborClassId: line.laborClassId,
                  vasServiceId: line.vasServiceId,
                  itemId: line.itemId,
                }))
              : undefined,
          origin: plan.origin as 'typed',
          originRef: plan.originRef,
          note: plan.note,
        });
      }
    }
    await logActivity(tx, ctx, {
      verb: 'job.duplicated',
      entityType: 'job',
      entityId: copy.id,
      jobId: copy.id,
      clientId: copy.clientId,
      meta: { fromJobId: source.id, fromNumber: source.number },
    });
    await recomputeJobs(tx, ctx, [copy.id]);
    return detail(ctx, copy.id, access, tx);
  });
});

export const archiveJob = scoped(async function archiveJob(
  ctx: DomainContext,
  jobId: string,
  archived = true,
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getJobRow(ctx, jobId, tx);
    if (archived && before.status === 'active')
      throw conflict('Finish, hold or cancel the job before you archive it.');
    if (Boolean(before.archivedAt) !== archived) {
      await tx
        .update(jobs)
        .set({
          archivedAt: archived ? new Date() : null,
          version: sql`version + 1`,
          updatedBy: ctx.userId,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, before.id));
      await logActivity(tx, ctx, {
        verb: archived ? 'job.archived' : 'job.unarchived',
        entityType: 'job',
        entityId: before.id,
        jobId: before.id,
        clientId: before.clientId,
      });
    }
    return detail(ctx, before.id, access, tx);
  });
});

/** Soft delete: the job and its numbers leave every screen and rollup. `restoreJob` undoes it. */
export const deleteJob = scoped(async function deleteJob(ctx: DomainContext, jobId: string): Promise<void> {
  await requirePulse(ctx, 'job:manage');
  await inTx(async (tx) => {
    const before = await getJobRow(ctx, jobId, tx);
    // A program or build bills to this job: Projects owns that link, so it goes first (SPEC 6.1).
    const billing = await billingProgramLabel(tx, ctx, before.id);
    if (billing.linked) throw conflict(jobDeleteRefused(billing.label));
    const closed = await closedMonths(tx, ctx.orgId);
    if (closed.size > 0) {
      const [hit] = await rows<{ m: string }>(
        tx,
        sql`SELECT to_char(min(date_trunc('month', d)), 'YYYY-MM-DD') AS m FROM (
              SELECT work_date AS d FROM pulse.production_entries WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL
              UNION ALL SELECT usage_date FROM pulse.material_usage WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL
              UNION ALL SELECT cost_date FROM pulse.cost_entries WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL
              UNION ALL SELECT revenue_date FROM pulse.revenue_entries WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL
              UNION ALL SELECT work_date FROM pulse.vas_entries WHERE org_id = ${ctx.orgId} AND job_id = ${before.id} AND deleted_at IS NULL
            ) u WHERE date_trunc('month', d)::date = ANY(${sql`ARRAY[${sql.join(
              [...closed].map((month) => sql`${month}`),
              sql`, `,
            )}]::date[]`})`,
      );
      if (hit?.m)
        throw conflict(
          `This job has rows in ${monthYear(hit.m)}, which is closed. Ask the owner to reopen it, or archive the job instead.`,
        );
    }
    await softDeleteRow(tx, ctx.orgId, 'jobs', before.id, 'That job');
    await logActivity(tx, ctx, {
      verb: 'job.deleted',
      entityType: 'job',
      entityId: before.id,
      jobId: before.id,
      clientId: before.clientId,
      before: { number: before.number, name: before.name },
    });
    await touchWholeJob(tx, ctx, before.id);
  });
});

export const restoreJob = scoped(async function restoreJob(
  ctx: DomainContext,
  jobId: string,
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const before = await getJobRow(ctx, jobId, tx, true);
    if (!before.deletedAt) return detail(ctx, before.id, access, tx);
    const taken = await rows(
      tx,
      sql`SELECT 1 FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND lower(number) = ${before.number.toLowerCase()} AND deleted_at IS NULL`,
    );
    if (taken.length > 0)
      throw conflict(`Another job now uses the number ${before.number}. Change that number first.`);
    await restoreRow(tx, ctx.orgId, 'jobs', before.id, 'That job');
    // A warehouse client earns through one job: a restored bill job must not be a second one.
    if (before.revenueSource === 'wms_bill')
      await claimWarehouseBill(tx, ctx, before.id, before.clientId, { restoring: true });
    await logActivity(tx, ctx, {
      verb: 'job.restored',
      entityType: 'job',
      entityId: before.id,
      jobId: before.id,
      clientId: before.clientId,
    });
    await restampProduction(tx, ctx.orgId, sql`src.job_id = ${before.id}`);
    await restampFixedJob(tx, ctx, before.id);
    await touchWholeJob(tx, ctx, before.id);
    return detail(ctx, before.id, access, tx);
  });
});

/* ---------------------------------------------------------------- dated prices */

export const listJobPrices = scoped(async function listJobPrices(
  ctx: DomainContext,
  jobId: string,
): Promise<JobPriceDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  const job = await getJobRowForReader(ctx, jobId, access);
  const found = await db
    .select()
    .from(jobPrices)
    .where(and(eq(jobPrices.orgId, ctx.orgId), eq(jobPrices.jobId, job.id)))
    .orderBy(desc(jobPrices.effectiveFrom));
  return found.map((row) => toPriceDTO(row, access));
});

export interface JobPriceInput {
  /** "From which day?" Left out means today at the job's site. Moved up to the first open day when it falls in a closed month. */
  effectiveFrom?: string | null;
  unitPrice?: string | null;
  billRateCents?: number | null;
  materialCostPerUnit?: string;
  note?: string | null;
}

/** First day on or after `date` that is not in a closed month. */
function firstOpenDay(date: string, closed: Set<string>): string {
  let current = date;
  for (let guard = 0; guard < 1200 && closed.has(`${current.slice(0, 7)}-01`); guard += 1) {
    const year = Number(current.slice(0, 4));
    const month = Number(current.slice(5, 7));
    current = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  }
  return current;
}

/**
 * Adds or edits a dated price row of a job (unit price, bill rate, material cost per unit) and
 * restamps the job's open production entries dated on or after it. Fields left out keep the
 * value of the row in force on that day. Returns the day the price really starts.
 */
export const setJobPrice = scoped(async function setJobPrice(
  ctx: DomainContext,
  jobId: string,
  input: JobPriceInput,
): Promise<{ effectiveFrom: string; moved: boolean; job: JobDetailDTO }> {
  const access = await requirePulse(ctx, 'revenue:manage');
  return inTx(async (tx) => {
    const job = await getJobRow(ctx, jobId, tx);
    const billing = await billingProgramLabel(tx, ctx, job.id);
    if (billing.linked) throw conflict(jobPricesFromProgram(billing.label));
    const site = await resolveSite(ctx, job.siteId, tx);
    const wanted = input.effectiveFrom ?? todayInZone(site.timezone);
    const closed = await closedMonths(tx, ctx.orgId);
    const effectiveFrom = wanted === '0001-01-01' ? wanted : firstOpenDay(wanted, closed);
    const [inForce] = await tx
      .select()
      .from(jobPrices)
      .where(and(eq(jobPrices.jobId, job.id), sql`${jobPrices.effectiveFrom} <= ${effectiveFrom}::date`))
      .orderBy(desc(jobPrices.effectiveFrom))
      .limit(1);
    const values = {
      unitPrice: input.unitPrice === undefined ? (inForce?.unitPrice ?? null) : input.unitPrice,
      billRateCents:
        input.billRateCents === undefined ? (inForce?.billRateCents ?? null) : input.billRateCents,
      materialCostPerUnit: input.materialCostPerUnit ?? inForce?.materialCostPerUnit ?? '0',
      note: cleanText(input.note),
    };
    const [existing] = await tx
      .select()
      .from(jobPrices)
      .where(and(eq(jobPrices.jobId, job.id), eq(jobPrices.effectiveFrom, effectiveFrom)));
    if (existing)
      await tx
        .update(jobPrices)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(jobPrices.id, existing.id));
    else
      await tx
        .insert(jobPrices)
        .values({ orgId: ctx.orgId, jobId: job.id, effectiveFrom, ...values, createdBy: ctx.userId });
    // The job row mirrors its newest price row.
    const [newest] = await tx
      .select()
      .from(jobPrices)
      .where(eq(jobPrices.jobId, job.id))
      .orderBy(desc(jobPrices.effectiveFrom))
      .limit(1);
    await tx
      .update(jobs)
      .set({
        unitPrice: newest!.unitPrice,
        billRateCents: newest!.billRateCents,
        materialCostPerUnit: newest!.materialCostPerUnit,
        version: sql`version + 1`,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, job.id));
    await logActivity(tx, ctx, {
      verb: 'price.changed',
      entityType: 'job',
      entityId: job.id,
      jobId: job.id,
      clientId: job.clientId,
      before: inForce
        ? {
            unitPrice: inForce.unitPrice,
            billRateCents: inForce.billRateCents,
            materialCostPerUnit: inForce.materialCostPerUnit,
          }
        : null,
      after: {
        unitPrice: values.unitPrice,
        billRateCents: values.billRateCents,
        materialCostPerUnit: values.materialCostPerUnit,
      },
      meta: { effectiveFrom, askedFor: wanted },
    });
    await restampProduction(
      tx,
      ctx.orgId,
      sql`src.job_id = ${job.id} AND src.work_date >= ${effectiveFrom}::date`,
    );
    await restampFixedJob(tx, ctx, job.id);
    const touched = newTouched();
    touched.jobIds.add(job.id);
    await finishWrite(tx, ctx, touched);
    return { effectiveFrom, moved: effectiveFrom !== wanted, job: await detail(ctx, job.id, access, tx) };
  });
});

/** Removes a dated price row (never the first one) and restamps from that day. */
export const deleteJobPrice = scoped(async function deleteJobPrice(
  ctx: DomainContext,
  priceId: string,
): Promise<JobDetailDTO> {
  const access = await requirePulse(ctx, 'revenue:manage');
  return inTx(async (tx) => {
    const [price] = isUuid(priceId)
      ? await tx
          .select()
          .from(jobPrices)
          .where(and(eq(jobPrices.orgId, ctx.orgId), eq(jobPrices.id, priceId)))
      : [];
    if (!price) throw notFound('That price');
    if (price.effectiveFrom === '0001-01-01')
      throw conflict('The first price of a job cannot be deleted. Edit it instead.');
    const billing = await billingProgramLabel(tx, ctx, price.jobId);
    if (billing.linked) throw conflict(jobPricesFromProgram(billing.label));
    await assertOpen(tx, ctx.orgId, [price.effectiveFrom]);
    await tx.delete(jobPrices).where(eq(jobPrices.id, price.id));
    const [newest] = await tx
      .select()
      .from(jobPrices)
      .where(eq(jobPrices.jobId, price.jobId))
      .orderBy(desc(jobPrices.effectiveFrom))
      .limit(1);
    if (newest)
      await tx
        .update(jobs)
        .set({
          unitPrice: newest.unitPrice,
          billRateCents: newest.billRateCents,
          materialCostPerUnit: newest.materialCostPerUnit,
          version: sql`version + 1`,
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, price.jobId));
    await logActivity(tx, ctx, {
      verb: 'price.changed',
      entityType: 'job',
      entityId: price.jobId,
      jobId: price.jobId,
      before: {
        unitPrice: price.unitPrice,
        billRateCents: price.billRateCents,
        materialCostPerUnit: price.materialCostPerUnit,
      },
      meta: { effectiveFrom: price.effectiveFrom, deleted: true },
    });
    await restampProduction(
      tx,
      ctx.orgId,
      sql`src.job_id = ${price.jobId} AND src.work_date >= ${price.effectiveFrom}::date`,
    );
    await restampFixedJob(tx, ctx, price.jobId);
    const touched = newTouched();
    touched.jobIds.add(price.jobId);
    await finishWrite(tx, ctx, touched);
    return detail(ctx, price.jobId, access, tx);
  });
});

/* ---------------------------------------------------------------- links to sibling records */

export const addJobLink = scoped(async function addJobLink(
  ctx: DomainContext,
  jobId: string,
  link: JobLinkInput,
): Promise<JobLinkDTO[]> {
  await requirePulse(ctx, 'job:manage');
  return inTx(async (tx) => {
    const job = await getJobRow(ctx, jobId, tx);
    await insertLinks(tx, ctx, job.id, [link]);
    const found = await readableLinks(
      ctx,
      await tx
        .select()
        .from(jobLinks)
        .where(and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.jobId, job.id)))
        .orderBy(asc(jobLinks.createdAt)),
    );
    const modules = await linkModules(ctx);
    return found.map((link) => toLinkDTO(link, modules, job));
  });
});

export const removeJobLink = scoped(async function removeJobLink(
  ctx: DomainContext,
  linkId: string,
): Promise<void> {
  await requirePulse(ctx, 'job:manage');
  await inTx(async (tx) => {
    const [mirror] = isUuid(linkId)
      ? await tx
          .select({ targetType: jobLinks.targetType, meta: jobLinks.meta, jobId: jobLinks.jobId })
          .from(jobLinks)
          .where(and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.id, linkId)))
      : [];
    if (mirror?.targetType === 'wms_client') {
      const [billJob] = await rows(
        tx,
        sql`SELECT 1 FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND id = ${mirror.jobId} AND revenue_source = 'wms_bill'`,
      );
      if (billJob)
        throw conflict(
          "This job earns from this client's warehouse bill. Let revenue come from this job's price first, then remove the link.",
        );
    }
    if (mirror && (mirror.targetType === 'pm_program' || mirror.targetType === 'pm_build')) {
      const key =
        typeof mirror.meta?.programKey === 'string'
          ? mirror.meta.programKey
          : typeof mirror.meta?.key === 'string'
            ? mirror.meta.key
            : null;
      throw conflict(
        `${key ?? 'This program'} bills to this job from Projects. Remove the link in Projects.`,
      );
    }
    // Removing a link is a link write into its app: it needs that app (CRM, WMS or Projects) at
    // full access (CR-4, F-127), the same as making it. A view only or locked app keeps its links.
    const mirrorType = mirror?.targetType as LinkTargetType | undefined;
    if (mirrorType) await requireLinkWrite(ctx, [mirrorType], 'change');
    const [row] = isUuid(linkId)
      ? await tx
          .delete(jobLinks)
          .where(and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.id, linkId)))
          .returning()
      : [];
    if (!row) throw notFound('That link');
    await logActivity(tx, ctx, {
      verb: 'link.removed',
      entityType: 'link',
      entityId: row.id,
      jobId: row.jobId,
      before: { targetType: row.targetType, targetId: row.targetId },
    });
  });
});

/**
 * Jobs linked to a sibling record (`/jobs/by-link`, the bridge). `core_customer` and `crm_account`
 * also match through the job's client. Newest first.
 */
export const findJobsByLink = scoped(async function findJobsByLink(
  ctx: DomainContext,
  type: LinkTargetType | 'core_customer',
  targetId: string,
): Promise<JobListItemDTO[]> {
  const access = await requirePulse(ctx, 'pulse:read');
  const id = targetId.trim();
  if (!id) return [];
  const viaLink =
    type === 'core_customer'
      ? []
      : await db
          .select({ jobId: jobLinks.jobId })
          .from(jobLinks)
          .where(
            and(eq(jobLinks.orgId, ctx.orgId), eq(jobLinks.targetType, type), eq(jobLinks.targetId, id)),
          );
  const ids = new Set(viaLink.map((row) => row.jobId));
  if ((type === 'core_customer' || type === 'crm_account' || type === 'wms_client') && isUuid(id)) {
    const column = type === 'crm_account' ? clients.crmAccountItemId : clients.coreCustomerId;
    const viaClient = await db
      .select({ id: jobs.id })
      .from(jobs)
      .innerJoin(clients, eq(clients.id, jobs.clientId))
      .where(and(eq(jobs.orgId, ctx.orgId), eq(column, id), isNull(jobs.deletedAt)));
    for (const row of viaClient) ids.add(row.id);
  }
  if (ids.size === 0) return [];
  const found = await joined(db)
    .where(and(eq(jobs.orgId, ctx.orgId), inArray(jobs.id, [...ids]), isNull(jobs.deletedAt)))
    .orderBy(desc(jobs.createdAt));
  const hours = await planHours(
    db,
    ctx.orgId,
    found.map((row) => row.job.id),
  );
  const mirrors = await programMirrorsByJob(
    db,
    ctx,
    found.map((row) => row.job.id),
  );
  return found.map((row) => ({
    ...toJobDTO(row, access),
    stats: toJobStatsDTO(row.stats, access, row.job.unitLabel),
    planLaborHours: hours.get(row.job.id) ?? null,
    program: programTag(mirrors.get(row.job.id) ?? []),
  }));
});

/** Deleted jobs, newest first, for the "Recently deleted" list. */
export const listDeletedJobs = scoped(async function listDeletedJobs(
  ctx: DomainContext,
): Promise<DeletedJobDTO[]> {
  const access = await requirePulse(ctx, 'job:manage');
  const found = await joined(db)
    .where(and(eq(jobs.orgId, ctx.orgId), isNotNull(jobs.deletedAt)))
    .orderBy(desc(jobs.deletedAt))
    .limit(200);
  // Who deleted each one comes from the activity log: the newest "job.deleted" line of the job.
  const ids = found.map((row) => row.job.id);
  const who = new Map<string, string | null>();
  if (ids.length > 0) {
    const lines = await db
      .select({ jobId: activity.entityId, actorId: activity.actorId })
      .from(activity)
      .where(
        and(eq(activity.orgId, ctx.orgId), eq(activity.verb, 'job.deleted'), inArray(activity.entityId, ids)),
      )
      .orderBy(desc(activity.createdAt));
    for (const line of lines) if (line.jobId && !who.has(line.jobId)) who.set(line.jobId, line.actorId);
  }
  return found.map((row) => ({
    ...toJobDTO(row, access),
    stats: toJobStatsDTO(row.stats, access, row.job.unitLabel),
    planLaborHours: null,
    deletedById: who.get(row.job.id) ?? null,
  }));
});
