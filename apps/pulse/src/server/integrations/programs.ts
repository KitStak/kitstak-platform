/**
 * Programs reader (docs/programs/SPEC.md 6.1): KitStak Programs in Projects feed per unit Pulse
 * jobs. Pulse never computes program money. It copies two stored things Projects writes:
 *
 *  - per unit snapshots in `pm.build_output` (one row per build per work date), and
 *  - posted fees in `pm.program_ledger`,
 *
 * both read through `@kitstak/db/programs`, the one shared loader, so the filters are the
 * Projects filters to the row. The `bills_to` edges in `core.record_links` decide which job a
 * program or a build feeds.
 *
 * Reads run through `siblingDb` (as the owner, so `core` and `pm` rows are visible) and keep
 * their own org filter. The edge read is strict (`throwOnError`): the sync takes rows away when
 * an edge is gone, so a failed read must never look like "no edges".
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { SiblingUse } from '@kitstak/entitlements';
import {
  loadBuildHoursByDay,
  loadPrepTimeByDay,
  loadProgramBuilds,
  loadProgramFacts,
  loadProgramMonthInputs,
  loadPublishedVersions,
  loadTrailingDays,
  programsAvailable,
  readBuildOutput,
  safeTimezone,
  readProgramMonth,
  type Executor as ProgramsExecutor,
  type ProgramBuildRow,
  type ProgramFacts,
  type ProgramMonthInputs,
  type ProgramMonthRead,
  type ProgramTrailingDay,
} from '@kitstak/db/programs';
import type { CardVersion, IsoDate, IsoMonth, OutputRow } from '@kitstak/programs-engine/types';
import { scoped } from '@/server/db/scope';
import { rows, type DomainContext } from '@/server/domain/_shared';
import { siblingDb, tableExists } from './detect';
import { logSoftFail } from './log';
import { projectsAllowing } from '@kitstak/pm-bridge/authorize';
import { integration } from '@kitstak/capabilities/registry';
import { orgSiblingLevel } from '@/server/entitlements';
import { projectAccessWhere, projectsReady } from './projects';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidList = (ids: readonly string[]) =>
  sql.join(
    [...new Set(ids.filter((id) => UUID.test(id)))].map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The shared loader takes a structural executor. Only `execute` is used by the readers. */
const shared = siblingDb as unknown as ProgramsExecutor;

/* ------------------------------------------------------------- detection */

const READY_TTL_MS = 60_000;
const readyCache = new Map<string, { ready: boolean; at: number }>();

/**
 * Programs can feed Pulse here: Projects allows the use and is installed, `pm.projects.kind` exists
 * (Projects 0006), the program tables exist, and `core.record_links` exists. Without them the
 * program sync step is skipped and program UI is hidden. Fails soft.
 *
 * The use follows CR-4. The default is `write`, full access only: the program sync, the program
 * link picker, a new job from a program and "Track in Pulse". Only a pure display read (the
 * Programs page and menu, a job's program block, lists that leave program jobs out) passes `read`,
 * which also answers true while Projects is view only, so the tracker shows read only.
 */
export const programsReady = scoped(async function programsReady(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  if ((await orgSiblingLevel(ctx.orgId, ...integration('pulse.programs', use))) === 'off') return false;
  const cacheKey = `${ctx.orgId}:${use}`;
  const hit = readyCache.get(cacheKey);
  if (hit && Date.now() - hit.at < READY_TTL_MS) return hit.ready;
  let ready = false;
  try {
    if (await projectsReady(ctx, use)) {
      const available = await programsAvailable(shared);
      ready = available.kinds && available.tables && (await tableExists('core.record_links'));
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programsReady', error);
    ready = false;
  }
  if (readyCache.size > 5000) readyCache.clear();
  readyCache.set(cacheKey, { ready, at: Date.now() });
  return ready;
});

/** True when `pm.projects.kind` exists (Projects 0006), so project lists can leave programs out. */
export const projectKindsReady = scoped(async function projectKindsReady(
  ctx: DomainContext,
): Promise<boolean> {
  try {
    return (await programsAvailable(shared)).kinds;
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.projectKindsReady', error);
    return false;
  }
});

/* ------------------------------------------------------------------ edges */

export interface ProgramEdge {
  readonly id: string;
  readonly fromType: 'pm_program' | 'pm_build';
  readonly fromId: string;
  readonly jobId: string;
  readonly meta: Record<string, unknown>;
}

/**
 * Every `bills_to` edge of the org that points at a Pulse job. Strict: a failed read throws
 * after the log line, so the sync never removes rows on a read that went wrong.
 */
export const programEdges = scoped(async function programEdges(ctx: DomainContext): Promise<ProgramEdge[]> {
  try {
    const found = await rows<{
      id: string;
      from_type: string;
      from_id: string;
      to_id: string;
      meta: Record<string, unknown> | null;
    }>(
      siblingDb,
      sql`select l.id::text as id, l.from_type, l.from_id, l.to_id, l.meta
            from core.record_links l
           where l.org_id = ${ctx.orgId}::uuid and l.relation = 'bills_to' and l.to_type = 'pulse_job'
             and l.from_type in ('pm_program', 'pm_build')
           order by l.created_at, l.id`,
    );
    return found
      .filter((row) => UUID.test(row.from_id) && UUID.test(row.to_id))
      .map((row) => ({
        id: row.id,
        fromType: row.from_type as 'pm_program' | 'pm_build',
        fromId: row.from_id.toLowerCase(),
        jobId: row.to_id.toLowerCase(),
        meta: row.meta ?? {},
      }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programEdges', error);
    throw error;
  }
});

/** Which of these edge ids still exist (the guard rail for an empty edge read). Strict. */
export const existingEdgeIds = scoped(async function existingEdgeIds(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Set<string>> {
  const clean = ids.filter((id) => UUID.test(id));
  if (clean.length === 0) return new Set();
  const found = await rows<{ id: string }>(
    siblingDb,
    sql`select id::text as id from core.record_links where org_id = ${ctx.orgId}::uuid and id in (${uuidList(clean)})`,
  );
  return new Set(found.map((row) => row.id));
});

/**
 * The programs this person manages prices on in Projects (`pricing:manage`, the right Projects asks for the same
 * link). Linking a job to a program needs it (F-257). A failed read is none of them, so nothing is linked.
 */
export const programsToPrice = scoped(async function programsToPrice(
  ctx: DomainContext,
  programIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(programIds.filter((id) => UUID.test(id)))];
  if (ctx.actorKind !== 'user') return new Set(ids);
  try {
    return await projectsAllowing(siblingDb, ctx, ids, 'projects.pricing.manage');
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programsToPrice', error);
    return new Set();
  }
});

/** The `bills_to` edge of one program, if it has one (live or not). Fail soft: null. */
export const programEdgeOf = scoped(async function programEdgeOf(
  ctx: DomainContext,
  programId: string,
): Promise<{ id: string; jobId: string } | null> {
  if (!UUID.test(programId)) return null;
  try {
    const [row] = await rows<{ id: string; to_id: string }>(
      siblingDb,
      sql`select id::text as id, to_uuid as to_id from core.record_links
           where org_id = ${ctx.orgId}::uuid and relation = 'bills_to' and from_type = 'pm_program' and from_uuid = ${programId}::uuid limit 1`,
    );
    return row ? { id: row.id, jobId: row.to_id } : null;
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programEdgeOf', error);
    return null;
  }
});

/* ------------------------------------------------------------------ feeds */

export interface ProgramFeed {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  /** Soft deleted in Projects. Its open rows leave Pulse; nothing new is written. */
  readonly deleted: boolean;
  readonly timezone: string;
  readonly unitSingular: string;
  readonly unitPlural: string;
  readonly startDate: IsoDate | null;
  readonly settledThrough: IsoDate | null;
  readonly coreCustomerId: string | null;
  /** Path in Projects (`/programs/GLOVE`). */
  readonly path: string;
}

export interface BuildFeed {
  readonly id: string;
  /** `GLOVE-212`, or `FRA-31` for a build in a project. */
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly containerId: string;
  readonly containerKey: string;
  readonly programId: string | null;
  readonly variantId: string | null;
  readonly buildDate: IsoDate;
  readonly deleted: boolean;
  readonly path: string;
}

/** Programs by id, live or soft deleted, with their settings. Strict when `throwOnError`. */
export const readPrograms = scoped(async function readPrograms(
  ctx: DomainContext,
  ids: readonly string[],
  options: { throwOnError?: boolean } = {},
): Promise<Map<string, ProgramFeed>> {
  const out = new Map<string, ProgramFeed>();
  if (ids.filter((id) => UUID.test(id)).length === 0) return out;
  try {
    const found = await rows<{
      id: string;
      key: string;
      name: string;
      status: string;
      deleted: boolean;
      timezone: string | null;
      unit_singular: string | null;
      unit_plural: string | null;
      start_date: string | null;
      settled_through: string | null;
      core_customer_id: string | null;
    }>(
      siblingDb,
      sql`select p.id::text as id, p.key, p.name, p.status, (p.deleted_at is not null) as deleted,
                 ps.timezone, ps.unit_singular, ps.unit_plural, p.start_date::text as start_date,
                 ps.settled_through::text as settled_through, p.crm_customer_id::text as core_customer_id
            from pm.projects p
            left join pm.program_settings ps on ps.program_id = p.id
           where p.org_id = ${ctx.orgId}::uuid and ${await projectAccessWhere(ctx)} and p.kind = 'program' and p.id in (${uuidList(ids)})`,
    );
    for (const row of found) {
      out.set(row.id, {
        id: row.id,
        key: row.key,
        name: row.name,
        status: row.status,
        deleted: Boolean(row.deleted),
        timezone: row.timezone || 'America/Chicago',
        unitSingular: row.unit_singular || 'unit',
        unitPlural: row.unit_plural || 'units',
        startDate: row.start_date,
        settledThrough: row.settled_through,
        coreCustomerId: row.core_customer_id,
        path: `/programs/${encodeURIComponent(row.key)}`,
      });
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.readPrograms', error);
    if (options.throwOnError) throw error;
  }
  return out;
});

/** Builds by id with their container, live or soft deleted. Strict when `throwOnError`. */
export const readBuilds = scoped(async function readBuilds(
  ctx: DomainContext,
  ids: readonly string[],
  options: { throwOnError?: boolean } = {},
): Promise<Map<string, BuildFeed>> {
  const out = new Map<string, BuildFeed>();
  if (ids.filter((id) => UUID.test(id)).length === 0) return out;
  try {
    const found = await rows<{
      id: string;
      number: number;
      title: string;
      container_id: string;
      container_key: string;
      container_kind: string;
      program_id: string | null;
      variant_id: string | null;
      build_date: string;
      deleted: boolean;
    }>(
      siblingDb,
      sql`select t.id::text as id, t.number, t.title, p.id::text as container_id, p.key as container_key, p.kind as container_kind,
                 b.program_id::text as program_id, b.variant_id::text as variant_id, b.build_date::text as build_date,
                 (t.deleted_at is not null or p.deleted_at is not null) as deleted
            from pm.builds b
            join pm.tasks t on t.id = b.task_id
            join pm.projects p on p.id = t.project_id
           where b.org_id = ${ctx.orgId}::uuid and t.org_id = b.org_id and p.org_id = t.org_id
             and ${await projectAccessWhere(ctx)} and b.task_id in (${uuidList(ids)})`,
    );
    for (const row of found) {
      const number = Number(row.number);
      out.set(row.id, {
        id: row.id,
        key: `${row.container_key}-${number}`,
        number,
        title: row.title,
        containerId: row.container_id,
        containerKey: row.container_key,
        programId: row.program_id,
        variantId: row.variant_id,
        buildDate: row.build_date,
        deleted: Boolean(row.deleted),
        path:
          row.container_kind === 'program'
            ? `/programs/${encodeURIComponent(row.container_key)}/${number}`
            : `/p/${encodeURIComponent(row.container_key)}/${number}`,
      });
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.readBuilds', error);
    if (options.throwOnError) throw error;
  }
  return out;
});

/**
 * The builds among `ids` whose status category is `cancelled` (fix list F-73). Their output no
 * longer counts in Projects or Pulse. Strict: a failed read throws, so it never looks like "none".
 */
export const cancelledBuildIds = scoped(async function cancelledBuildIds(
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.filter((id) => UUID.test(id)).length === 0) return new Set();
  const found = await rows<{ id: string }>(
    siblingDb,
    sql`select t.id::text as id from pm.tasks t join pm.statuses s on s.id = t.status_id
         where t.org_id = ${ctx.orgId}::uuid and t.id in (${uuidList(ids)}) and s.category = 'cancelled'`,
  );
  return new Set(found.map((row) => row.id));
});

/** Builds of the org by key (`GLOVE-212`), for the words on a read only Pulse line. Fail soft. */
export const buildKeysOf = scoped(async function buildKeysOf(
  ctx: DomainContext,
  buildIds: readonly string[],
): Promise<Map<string, string>> {
  const builds = await readBuilds(ctx, buildIds);
  return new Map([...builds.values()].map((build) => [build.id, build.key]));
});

export interface ProgramVariant {
  readonly id: string;
  readonly programId: string;
  readonly key: string;
  readonly name: string;
  readonly sku: string | null;
  readonly color: string | null;
  readonly position: string;
  readonly retired: boolean;
  readonly deleted: boolean;
  /** Standard material cost for one unit, currency units with 4 places. */
  readonly materialCostPerUnit: string | null;
}

/** Variants of the given programs, including removed ones (so old rows still have a name). Fail soft. */
export const programVariants = scoped(async function programVariants(
  ctx: DomainContext,
  programIds: readonly string[],
  options: { throwOnError?: boolean } = {},
): Promise<Map<string, ProgramVariant>> {
  const out = new Map<string, ProgramVariant>();
  if (programIds.filter((id) => UUID.test(id)).length === 0) return out;
  try {
    const found = await rows<{
      id: string;
      program_id: string;
      key: string;
      name: string;
      sku: string | null;
      color: string | null;
      position: string;
      status: string;
      deleted: boolean;
      material_cost_per_unit: string | null;
    }>(
      siblingDb,
      sql`select v.id::text as id, v.program_id::text as program_id, v.key, v.name, v.sku, v.color, v.position, v.status,
                 (v.deleted_at is not null) as deleted, v.material_cost_per_unit::text as material_cost_per_unit
            from pm.program_variants v
            join pm.projects p on p.id = v.program_id and p.org_id = v.org_id
           where v.org_id = ${ctx.orgId}::uuid and ${await projectAccessWhere(ctx)} and v.program_id in (${uuidList(programIds)})
           order by v.position, v.name`,
    );
    for (const row of found) {
      out.set(row.id, {
        id: row.id,
        programId: row.program_id,
        key: row.key,
        name: row.name,
        sku: row.sku,
        color: row.color,
        position: row.position,
        retired: row.status === 'retired',
        deleted: Boolean(row.deleted),
        materialCostPerUnit: row.material_cost_per_unit,
      });
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programVariants', error);
    if (options.throwOnError) throw error;
  }
  return out;
});

/** Non build tasks of a program (prep work), for per task labor rows. Strict. */
export const prepTaskIds = scoped(async function prepTaskIds(
  ctx: DomainContext,
  programId: string,
): Promise<string[]> {
  if (!UUID.test(programId)) return [];
  const found = await rows<{ id: string }>(
    siblingDb,
    sql`select t.id::text as id from pm.tasks t where t.org_id = ${ctx.orgId}::uuid and t.project_id = ${programId}::uuid and t.kind <> 'build' and t.deleted_at is null`,
  );
  return found.map((row) => row.id);
});

export interface ProgramTaskName {
  readonly id: string;
  /** `GLOVE-3`. */
  readonly key: string;
  readonly title: string;
  readonly deleted: boolean;
}

/** Prep tasks of programs by id (live or soft deleted), for the words on a Cost by task row. Fail soft. */
export const programTaskNames = scoped(async function programTaskNames(
  ctx: DomainContext,
  taskIds: readonly string[],
): Promise<Map<string, ProgramTaskName>> {
  const out = new Map<string, ProgramTaskName>();
  if (taskIds.filter((id) => UUID.test(id)).length === 0) return out;
  try {
    const found = await rows<{
      id: string;
      number: number;
      title: string;
      container_key: string;
      deleted: boolean;
    }>(
      siblingDb,
      sql`select t.id::text as id, t.number, t.title, p.key as container_key, (t.deleted_at is not null or p.deleted_at is not null) as deleted
            from pm.tasks t join pm.projects p on p.id = t.project_id
           where t.org_id = ${ctx.orgId}::uuid and p.org_id = t.org_id
             and ${await projectAccessWhere(ctx)} and t.id in (${uuidList(taskIds)})`,
    );
    for (const row of found)
      out.set(row.id, {
        id: row.id,
        key: `${row.container_key}-${Number(row.number)}`,
        title: row.title,
        deleted: Boolean(row.deleted),
      });
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programTaskNames', error);
  }
  return out;
});

/* ------------------------------------------------------------ money reads */

/** Stored money of one program month: output snapshots and posted fees. Strict. */
export const programMonth = scoped(async function programMonth(
  ctx: DomainContext,
  programId: string,
  month: IsoMonth,
): Promise<ProgramMonthRead> {
  return readProgramMonth(shared, ctx.orgId, programId, month);
});

/** Live output of builds in a date range (builds billed on their own, outside a program). Strict. */
export const buildOutput = scoped(async function buildOutput(
  ctx: DomainContext,
  buildIds: readonly string[],
  range: { from: IsoDate; to: IsoDate },
): Promise<OutputRow[]> {
  return readBuildOutput(shared, ctx.orgId, buildIds, range);
});

/** Labor minutes and people per build per day in `timezone`. Strict. */
export const buildHours = scoped(async function buildHours(
  ctx: DomainContext,
  input: { buildIds: readonly string[]; timezone: string; from: IsoDate; to: IsoDate },
) {
  return loadBuildHoursByDay(shared, ctx.orgId, input);
});

/** Prep task labor per day, per task for `perTaskIds`, folded per program for the rest. Strict. */
export const prepHours = scoped(async function prepHours(
  ctx: DomainContext,
  input: { programId: string; timezone: string; from: IsoDate; to: IsoDate; perTaskIds: readonly string[] },
) {
  return loadPrepTimeByDay(shared, ctx.orgId, input);
});

/* ------------------------------------------------------------------ picker */

export interface ProgramPick {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  readonly unitPlural: string;
  readonly coreCustomerId: string | null;
  readonly customerName: string | null;
  /** The Pulse job this program already bills to, if any. */
  readonly billsToJobId: string | null;
  readonly path: string;
}

/**
 * Programs for Pulse's "Link a program" picker: live, not archived, in this org. A client hint
 * (`coreCustomerId`) sorts that customer's programs first. Fail soft: an empty list.
 */
export const listProgramsForPicker = scoped(async function listProgramsForPicker(
  ctx: DomainContext,
  input: { q?: string | null; coreCustomerId?: string | null } = {},
): Promise<ProgramPick[]> {
  if (!(await programsReady(ctx))) return [];
  try {
    const text = (input.q ?? '').trim().slice(0, 80);
    const customer = input.coreCustomerId && UUID.test(input.coreCustomerId) ? input.coreCustomerId : null;
    const found = await rows<{
      id: string;
      key: string;
      name: string;
      status: string;
      unit_plural: string | null;
      core_customer_id: string | null;
      customer_name: string | null;
      job_id: string | null;
    }>(
      siblingDb,
      sql`select p.id::text as id, p.key, p.name, p.status, ps.unit_plural, p.crm_customer_id::text as core_customer_id, c.name as customer_name,
                 (select l.to_uuid from core.record_links l where l.org_id = p.org_id and l.relation = 'bills_to' and l.from_type = 'pm_program' and l.from_uuid = p.id limit 1) as job_id
            from pm.projects p
            left join pm.program_settings ps on ps.program_id = p.id
            left join core.customers c on c.id = p.crm_customer_id
           where p.org_id = ${ctx.orgId}::uuid and ${await projectAccessWhere(ctx)} and p.kind = 'program' and p.deleted_at is null and p.is_template = false
             and p.status not in ('archived', 'completed')
             and ${text ? sql`(p.name ilike ${`%${text}%`} or p.key ilike ${`${text}%`})` : sql`true`}
           order by ${customer ? sql`(p.crm_customer_id = ${customer}::uuid) desc nulls last,` : sql``} p.name
           limit 30`,
    );
    return found.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      status: row.status,
      unitPlural: row.unit_plural || 'units',
      coreCustomerId: row.core_customer_id,
      customerName: row.customer_name,
      billsToJobId: row.job_id,
      path: `/programs/${encodeURIComponent(row.key)}`,
    }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.listProgramsForPicker', error);
    return [];
  }
});

/**
 * True when the build, or its program, bills to this job (a `bills_to` edge). A typed Pulse line
 * may then be tagged to the build. Fail soft: false.
 */
export const buildBillsToJob = scoped(async function buildBillsToJob(
  ctx: DomainContext,
  build: { readonly id: string; readonly programId: string | null },
  jobId: string,
): Promise<boolean> {
  if (!UUID.test(build.id) || !UUID.test(jobId)) return false;
  try {
    const [row] = await rows<{ ok: boolean }>(
      siblingDb,
      sql`select exists (select 1 from core.record_links l
                          where l.org_id = ${ctx.orgId}::uuid and l.relation = 'bills_to' and l.to_type = 'pulse_job' and l.to_uuid = ${jobId}::uuid
                            and ((l.from_type = 'pm_build' and l.from_uuid = ${build.id}::uuid)
                              ${build.programId && UUID.test(build.programId) ? sql`or (l.from_type = 'pm_program' and l.from_uuid = ${build.programId}::uuid)` : sql``})) as ok`,
    );
    return Boolean(row?.ok);
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.buildBillsToJob', error);
    return false;
  }
});

/** Live builds of the given programs (ids only), for labor on days with time and no output. Strict. */
export const programBuildIds = scoped(async function programBuildIds(
  ctx: DomainContext,
  programIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (programIds.filter((id) => UUID.test(id)).length === 0) return out;
  const found = await rows<{ program_id: string; build_id: string }>(
    siblingDb,
    sql`select b.program_id::text as program_id, b.task_id::text as build_id
          from pm.builds b
          join pm.tasks t on t.id = b.task_id and t.deleted_at is null
          join pm.projects p on p.id = t.project_id and p.deleted_at is null
         where b.org_id = ${ctx.orgId}::uuid and b.program_id in (${uuidList(programIds)})`,
  );
  for (const row of found) out.set(row.program_id, [...(out.get(row.program_id) ?? []), row.build_id]);
  return out;
});

/** Programs and builds that bill to this job (`bills_to` edges). Strict when `throwOnError`. */
export const edgesToJob = scoped(async function edgesToJob(
  ctx: DomainContext,
  jobId: string,
  options: { throwOnError?: boolean } = {},
): Promise<{ fromType: 'pm_program' | 'pm_build'; fromId: string; title: string | null }[]> {
  if (!UUID.test(jobId)) return [];
  try {
    if (!(await tableExists('core.record_links'))) return [];
    const found = await rows<{
      from_type: 'pm_program' | 'pm_build';
      from_id: string;
      cached_title: string | null;
    }>(
      siblingDb,
      sql`select from_type, from_uuid as from_id, cached_title from core.record_links
           where org_id = ${ctx.orgId}::uuid and relation = 'bills_to' and to_type = 'pulse_job' and to_uuid = ${jobId}::uuid
           order by (from_type = 'pm_program') desc, created_at`,
    );
    return found.map((row) => ({ fromType: row.from_type, fromId: row.from_id, title: row.cached_title }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.edgesToJob', error);
    if (options.throwOnError) throw error;
    return [];
  }
});

/** The price card version number in force on a day (`2` for v2), or null. Fail soft. */
export const cardVersionInForce = scoped(async function cardVersionInForce(
  ctx: DomainContext,
  programId: string,
  date: IsoDate,
): Promise<number | null> {
  if (!UUID.test(programId)) return null;
  try {
    const [row] = await rows<{ number: number | null }>(
      siblingDb,
      sql`select v.number from pm.price_card_versions v
           where v.org_id = ${ctx.orgId}::uuid and v.program_id = ${programId}::uuid and v.status = 'published' and v.deleted_at is null
             and v.effective_from <= ${date}::date
           order by v.effective_from desc limit 1`,
    );
    return row?.number === null || row?.number === undefined ? null : Number(row.number);
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.cardVersionInForce', error);
    return null;
  }
});

/* --------------------------------------------------------- tracker reads */

export interface ProgramDirectoryRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  /** Soft deleted in Projects. Pulse keeps its past months, read only. */
  readonly deleted: boolean;
  readonly timezone: string;
  readonly unitSingular: string;
  readonly unitPlural: string;
  readonly startDate: IsoDate | null;
  /** `pm.program_settings.monthly_target_cents`, whole cents as text. */
  readonly monthlyTargetCents: string | null;
  readonly coreCustomerId: string | null;
  readonly crmItemId: string | null;
  readonly customerName: string | null;
  /** The Pulse job a `bills_to` edge of the program points at, if any. */
  readonly billsToJobId: string | null;
  /** Path in Projects (`/programs/GLOVE`). */
  readonly path: string;
}

/**
 * Every program of the org (not templates), live or soft deleted, with its settings, its
 * customer and the job it bills to: the tracker's list and its key lookups. With `key` only the
 * programs with that key (case insensitive) are read. Strict when `throwOnError`, else empty.
 */
export const programDirectory = scoped(async function programDirectory(
  ctx: DomainContext,
  options: {
    key?: string | null;
    ids?: readonly string[];
    throwOnError?: boolean;
    /** CR-4: `write` (the default) for the sync and tracking, `read` only for the tracker's pages. */
    use?: SiblingUse;
  } = {},
): Promise<ProgramDirectoryRow[]> {
  if (!(await programsReady(ctx, options.use ?? 'write'))) return [];
  const key = options.key?.trim().slice(0, 12) ?? null;
  const ids = options.ids ? options.ids.filter((id) => UUID.test(id)) : null;
  if (ids && ids.length === 0) return [];
  try {
    const found = await rows<{
      id: string;
      key: string;
      name: string;
      status: string;
      deleted: boolean;
      timezone: string | null;
      unit_singular: string | null;
      unit_plural: string | null;
      start_date: string | null;
      target: string | null;
      core_customer_id: string | null;
      crm_item_id: string | null;
      customer_name: string | null;
      job_id: string | null;
    }>(
      siblingDb,
      sql`select p.id::text as id, p.key, p.name, p.status, (p.deleted_at is not null) as deleted, ps.timezone, ps.unit_singular, ps.unit_plural,
                 p.start_date::text as start_date, ps.monthly_target_cents::text as target, p.crm_customer_id::text as core_customer_id,
                 p.crm_item_id::text as crm_item_id, c.name as customer_name,
                 (select l.to_uuid from core.record_links l where l.org_id = p.org_id and l.relation = 'bills_to' and l.from_type = 'pm_program'
                     and l.from_uuid = p.id and l.to_type = 'pulse_job' order by l.created_at limit 1) as job_id
            from pm.projects p
            left join pm.program_settings ps on ps.program_id = p.id
            left join core.customers c on c.id = p.crm_customer_id
           where p.org_id = ${ctx.orgId}::uuid and ${await projectAccessWhere(ctx)} and p.kind = 'program' and p.is_template = false
             ${key ? sql`and upper(p.key) = upper(${key})` : sql``}
             ${ids ? sql`and p.id in (${uuidList(ids)})` : sql``}
           order by (p.deleted_at is not null), p.deleted_at desc nulls first, p.name, p.key`,
    );
    return found.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      status: row.status,
      deleted: Boolean(row.deleted),
      timezone: row.timezone || 'America/Chicago',
      unitSingular: row.unit_singular || 'unit',
      unitPlural: row.unit_plural || 'units',
      startDate: row.start_date,
      monthlyTargetCents: row.target,
      coreCustomerId: row.core_customer_id,
      crmItemId: row.crm_item_id,
      customerName: row.customer_name,
      billsToJobId: row.job_id && UUID.test(row.job_id) ? row.job_id : null,
      path: `/programs/${encodeURIComponent(row.key)}`,
    }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programDirectory', error);
    if (options.throwOnError) throw error;
    return [];
  }
});

export interface ProgramPlanSource {
  readonly facts: ProgramFacts;
  readonly monthInputs: ProgramMonthInputs;
  readonly builds: ProgramBuildRow[];
  readonly trailing: ProgramTrailingDay[];
}

/**
 * Everything `programMonthPlan` reads from Projects for one month, read as of `asOf` (today in
 * the program zone, or the first day of a month not started yet), through the shared loader so
 * it is what Projects reads. Null when the program is not there. Strict: a failed read throws.
 */
export const programPlanSource = scoped(async function programPlanSource(
  ctx: DomainContext,
  programId: string,
  month: IsoMonth,
  asOf: IsoDate,
): Promise<ProgramPlanSource | null> {
  if (!UUID.test(programId)) return null;
  const facts = await loadProgramFacts(shared, ctx.orgId, programId);
  if (!facts) return null;
  const from = `${month}-01`;
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
  const readAsOf = asOf < from ? from : asOf;
  const trailingFrom = new Date(Date.parse(`${readAsOf}T00:00:00Z`) - 45 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const [monthInputs, builds, trailing] = await Promise.all([
    loadProgramMonthInputs(shared, ctx.orgId, programId, month),
    loadProgramBuilds(shared, ctx.orgId, programId, { from, to }),
    loadTrailingDays(shared, ctx.orgId, programId, { from: trailingFrom, before: readAsOf }),
  ]);
  return { facts, monthInputs, builds, trailing };
});

export interface ProgramPersonTime {
  readonly userId: string;
  readonly name: string;
  /** `build`: time on builds of the program. `prep`: time on its other tasks. */
  readonly kind: 'build' | 'prep';
  readonly minutes: number;
}

/**
 * Time logged in Projects on a program's tasks in a date range, per person and per kind, in the
 * program zone (the same filters as the build and prep labor rows). Fail soft: empty.
 */
export const programTimeByPerson = scoped(async function programTimeByPerson(
  ctx: DomainContext,
  input: { programId: string; timezone: string; from: IsoDate; to: IsoDate },
): Promise<ProgramPersonTime[]> {
  if (!UUID.test(input.programId)) return [];
  const zone = safeTimezone(input.timezone);
  try {
    const found = await rows<{
      user_id: string;
      name: string | null;
      kind: string;
      minutes: string | number;
    }>(
      siblingDb,
      sql`select te.user_id::text as user_id, u.name, case when t.kind = 'build' then 'build' else 'prep' end as kind, sum(te.duration_minutes)::bigint as minutes
            from pm.time_entries te
            join pm.tasks t on t.id = te.task_id and t.deleted_at is null
            join pm.projects p on p.id = t.project_id and p.deleted_at is null
            left join core."user" u on u.id = te.user_id
           where te.org_id = ${ctx.orgId}::uuid and t.org_id = te.org_id and p.org_id = t.org_id
             and ${await projectAccessWhere(ctx)} and (t.project_id = ${input.programId}::uuid
                 or t.id in (select b.task_id from pm.builds b where b.org_id = ${ctx.orgId}::uuid and b.program_id = ${input.programId}::uuid))
             and te.deleted_at is null and te.ended_at is not null and te.duration_minutes > 0
             and te.started_at >= (${input.from}::date::timestamp at time zone ${zone})
             and te.started_at < ((${input.to}::date + 1)::timestamp at time zone ${zone})
           group by 1, 2, 3
           order by 4 desc, 2`,
    );
    return found.map((row) => ({
      userId: row.user_id,
      name: row.name || 'Someone in Projects',
      kind: row.kind === 'build' ? 'build' : 'prep',
      minutes: Number(row.minutes),
    }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'programs.programTimeByPerson', error);
    return [];
  }
});

/** The program's merged calendar and money settings plus its published card versions. Null when the program is not there. Strict. */
export const programCardFacts = scoped(async function programCardFacts(
  ctx: DomainContext,
  programId: string,
): Promise<{ facts: ProgramFacts; versions: CardVersion[] } | null> {
  if (!UUID.test(programId)) return null;
  const facts = await loadProgramFacts(shared, ctx.orgId, programId);
  if (!facts) return null;
  return { facts, versions: await loadPublishedVersions(shared, ctx.orgId, programId) };
});
