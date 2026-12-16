/**
 * Projects reader: projects a person may see, and logged time per day for linked projects.
 * Read only, fail soft: when Projects is not licensed, not installed, or anything goes wrong,
 * every function answers with an empty list. Pulse never writes into `pm.*` here.
 *
 * Time comes from `pm.time_entries`: finished entries only (`ended_at` set, not deleted), summed
 * per day in the site's time zone. Projects stores no pay rate. Pulse costs the hours with its
 * own labor rate.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { projectViewer, projectVisibility } from '@kitstak/pm-bridge';
import type { SiblingUse } from '@kitstak/entitlements';
import { scoped } from '@/server/db/scope';
import { rows, type DomainContext } from '@/server/domain/_shared';
import { integrationAvailability, tableExists, siblingDb } from './detect';
import { logSoftFail } from './log';

export interface PmProject {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  readonly health: string;
  readonly dueDate: string | null;
  readonly coreCustomerId: string | null;
  readonly crmItemId: string | null;
  /** Share of top level tasks that are done, 0 to 100, or null with no tasks. */
  readonly percentDone: number | null;
  /** Path inside the Projects app. */
  readonly path: string;
}

export interface PmTimeDay {
  readonly projectId: string;
  readonly workDate: string;
  readonly minutes: number;
  /** Distinct people who logged time that day. */
  readonly people: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Projects allows the use and its tables are here (CR-4). The default is `write`: syncs, programs,
 * the link dialog and the task pickers need full access. Only a pure display read passes `read`.
 */
export const projectsReady = scoped(async function projectsReady(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  try {
    if (!(await integrationAvailability(ctx, use)).projects) return false;
    return (
      (await tableExists('pm.projects')) &&
      (await tableExists('pm.tasks')) &&
      (await tableExists('pm.time_entries'))
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.projectsReady', error);
    return false;
  }
});

const KIND_TTL_MS = 5 * 60_000;
let kindCache: { ready: boolean; at: number } | null = null;

/**
 * True when `pm.projects.kind` and `pm.tasks.kind` exist (Projects 0006). Programs and builds are
 * rows of the same tables; with the columns there, project surfaces leave them out. Cached, fail soft.
 */
async function kindColumns(ctx: DomainContext): Promise<boolean> {
  if (kindCache && Date.now() - kindCache.at < KIND_TTL_MS) return kindCache.ready;
  try {
    const result = await siblingDb.execute<{ ready: boolean }>(
      sql`select (select count(*) from information_schema.columns
                    where table_schema = 'pm' and table_name in ('projects', 'tasks') and column_name = 'kind') = 2 as ready`,
    );
    kindCache = { ready: Boolean(result.rows[0]?.ready), at: Date.now() };
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.kindColumns', error);
    kindCache = { ready: false, at: Date.now() };
  }
  return kindCache.ready;
}

/**
 * Resolve Projects access on each request, independently of the Pulse role.
 * The caller supplies the org and lifecycle predicates (program history includes
 * deleted programs). Sync runs with its own integration actor, never as a user.
 */
export const projectAccessWhere = scoped(async function projectAccessWhere(ctx: DomainContext): Promise<SQL> {
  if (ctx.actorKind !== 'user') return sql`true`;
  const viewer = await projectViewer(siblingDb, ctx);
  if (!viewer) return sql`false`;
  const related = sql`p.owner_id = ${ctx.userId} or exists (select 1 from pm.project_members m where m.project_id = p.id and m.user_id = ${ctx.userId})`;
  return projectVisibility(viewer, sql`p.id`, sql`p.visibility`, related);
});

async function projectRows(ctx: DomainContext, where: SQL, limit: number): Promise<PmProject[]> {
  // Programs live in the same table; they link to a job through the Program link, never as a project.
  const onlyProjects = (await kindColumns(ctx)) ? sql`p.kind = 'project'` : sql`true`;
  const found = await rows<{
    id: string;
    key: string;
    name: string;
    status: string;
    health: string;
    due_date: string | null;
    core_customer_id: string | null;
    crm_item_id: string | null;
    total: number;
    done: number;
  }>(
    siblingDb,
    sql`select p.id::text as id, p.key, p.name, p.status, p.health, p.due_date::text as due_date,
               p.crm_customer_id::text as core_customer_id, p.crm_item_id::text as crm_item_id,
               (select count(*)::int from pm.tasks t where t.project_id = p.id and t.deleted_at is null and t.parent_task_id is null) as total,
               (select count(*)::int from pm.tasks t join pm.statuses s on s.id = t.status_id
                 where t.project_id = p.id and t.deleted_at is null and t.parent_task_id is null and s.category = 'done') as done
          from pm.projects p
         where p.org_id = ${ctx.orgId} and p.deleted_at is null and p.is_template = false and ${onlyProjects} and ${await projectAccessWhere(ctx)} and ${where}
         order by (p.status in ('completed', 'archived')), p.updated_at desc
         limit ${limit}`,
  );
  return found.map((row) => ({
    id: row.id,
    key: row.key,
    name: row.name,
    status: row.status,
    health: row.health,
    dueDate: row.due_date,
    coreCustomerId: row.core_customer_id,
    crmItemId: row.crm_item_id,
    percentDone: row.total > 0 ? Math.round((row.done / row.total) * 100) : null,
    path: `/p/${row.key}`,
  }));
}

/** Projects by id. `use` is `write` unless the caller only shows them (`projectsReady`). */
export const getProjects = scoped(async function getProjects(
  ctx: DomainContext,
  ids: readonly string[],
  use: SiblingUse = 'write',
): Promise<PmProject[]> {
  const clean = [...new Set(ids.filter((id) => UUID.test(id)))];
  if (clean.length === 0 || !(await projectsReady(ctx, use))) return [];
  try {
    return await projectRows(
      ctx,
      sql`p.id in (${sql.join(
        clean.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
      clean.length,
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.getProjects', error);
    return [];
  }
});

export const searchProjects = scoped(async function searchProjects(
  ctx: DomainContext,
  query: string,
  limit = 12,
): Promise<PmProject[]> {
  if (!(await projectsReady(ctx))) return [];
  try {
    const text = query.trim().slice(0, 80);
    return await projectRows(
      ctx,
      text ? sql`(p.name ilike ${`%${text}%`} or p.key ilike ${`${text}%`})` : sql`true`,
      Math.min(limit, 50),
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.searchProjects', error);
    return [];
  }
});

/**
 * Finished time entries of the given projects, summed per day in `timezone`. A day is the day
 * the entry started. Entries still running and deleted entries are left out. With
 * `throwOnError` a failed read throws (after the log line) instead of reading as "no time", for a
 * caller that takes rows away when time is gone.
 */
export const projectTimeByDay = scoped(async function projectTimeByDay(
  ctx: DomainContext,
  projectIds: readonly string[],
  timezone: string,
  options: { throwOnError?: boolean } = {},
): Promise<PmTimeDay[]> {
  const clean = [...new Set(projectIds.filter((id) => UUID.test(id)))];
  if (clean.length === 0) return [];
  if (!(await projectsReady(ctx))) {
    if (options.throwOnError) throw new Error('Projects is unavailable.');
    return [];
  }
  try {
    const found = await rows<{
      project_id: string;
      work_date: string | null;
      minutes: number;
      people: number;
    }>(
      siblingDb,
      sql`select p.id::text as project_id, ((te.started_at at time zone ${timezone})::date)::text as work_date,
                 sum(te.duration_minutes)::int as minutes, count(distinct te.user_id)::int as people
            from pm.projects p
            left join pm.time_entries te on te.project_id = p.id and te.org_id = p.org_id
             and te.deleted_at is null and te.ended_at is not null and coalesce(te.duration_minutes, 0) > 0
           where p.org_id = ${ctx.orgId} and p.deleted_at is null and ${await projectAccessWhere(ctx)}
             and p.id in (${sql.join(
               clean.map((id) => sql`${id}::uuid`),
               sql`, `,
             )})
           group by 1, 2
           order by 1, 2`,
    );
    // A visible project without time has one null day. Missing projects must
    // abort strict reconciliation before it treats hidden time as removed.
    if (options.throwOnError && new Set(found.map((row) => row.project_id)).size !== clean.length)
      throw new Error('Could not read every linked project.');
    return found.flatMap((row) =>
      row.work_date === null
        ? []
        : {
            projectId: row.project_id,
            workDate: row.work_date,
            minutes: Number(row.minutes) || 0,
            people: Number(row.people) || 0,
          },
    );
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.projectTimeByDay', error);
    if (options.throwOnError) throw error;
    return [];
  }
});

export interface PmTask {
  readonly id: string;
  readonly projectId: string;
  readonly projectKey: string;
  /** Task number inside its project, like 12 in ADV-12. */
  readonly number: number;
  readonly title: string;
  /** True when its status is in the done group. */
  readonly done: boolean;
  /** True when the task was deleted in Projects. Kept so old entries still show its name. */
  readonly gone: boolean;
  /** The project section the task sits in, like "Floor", or null. */
  readonly sectionName: string | null;
}

/** The section that holds the work people log hours against. */
export const FLOOR_SECTION = 'floor';

/**
 * The tasks an operator picks from on Log work. In a project with a "Floor" section only its tasks
 * are offered, so office tasks (buying, approvals) stay out of the list; a project without one offers
 * every task. Done and deleted tasks are left out, except a task in `keepIds` (a line already points
 * at it, so the picker must still show it).
 */
export function pickableTasks(tasks: readonly PmTask[], keepIds: ReadonlySet<string> = new Set()): PmTask[] {
  const withFloor = new Set(
    tasks
      .filter((task) => !task.gone && task.sectionName?.trim().toLowerCase() === FLOOR_SECTION)
      .map((task) => task.projectId),
  );
  return tasks.filter((task) => {
    if (keepIds.has(task.id)) return true;
    if (task.gone || task.done) return false;
    return !withFloor.has(task.projectId) || task.sectionName?.trim().toLowerCase() === FLOOR_SECTION;
  });
}

/**
 * The tasks of the given projects (or programs), for tagging production entries (0014). Read as
 * the viewer: a job link cannot expand their Projects access.
 * Deleted tasks are left out unless their id is in
 * `keepIds` (an entry already points at it, so its name must still show). `include: 'tasks'`
 * (the Log work picker) leaves builds out, since build lines come from Projects; `'all'` (checks)
 * keeps them. `use` is `write` (pickers, checks and imports) unless the caller only shows task
 * names (`projectsReady`). Fail soft: an empty list.
 */
export const tasksOfProjects = scoped(async function tasksOfProjects(
  ctx: DomainContext,
  projectIds: readonly string[],
  keepIds: readonly string[] = [],
  options: { include?: 'tasks' | 'all'; use?: SiblingUse } = {},
): Promise<PmTask[]> {
  const clean = [...new Set(projectIds.filter((id) => UUID.test(id)))];
  if (clean.length === 0 || !(await projectsReady(ctx, options.use))) return [];
  const keep = [...new Set(keepIds.filter((id) => UUID.test(id)))];
  const kept =
    keep.length > 0
      ? sql`or t.id in (${sql.join(
          keep.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`
      : sql``;
  const kinds =
    (options.include ?? 'tasks') === 'tasks' && (await kindColumns(ctx)) ? sql`and t.kind <> 'build'` : sql``;
  try {
    const found = await rows<{
      id: string;
      project_id: string;
      key: string;
      number: number;
      title: string;
      done: boolean;
      gone: boolean;
      section_name: string | null;
    }>(
      siblingDb,
      sql`select t.id::text as id, t.project_id::text as project_id, p.key, t.number, t.title,
                 coalesce(s.category = 'done', false) as done, (t.deleted_at is not null) as gone, sec.name as section_name
            from pm.tasks t
            join pm.projects p on p.id = t.project_id
            left join pm.statuses s on s.id = t.status_id
            left join pm.sections sec on sec.id = t.section_id
           where t.org_id = ${ctx.orgId} and p.org_id = t.org_id and p.deleted_at is null
             and ${await projectAccessWhere(ctx)} and t.project_id in (${sql.join(
               clean.map((id) => sql`${id}::uuid`),
               sql`, `,
             )})
             and (t.deleted_at is null ${kept}) ${kinds}
           order by p.key, t.position, t.number`,
    );
    return found.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      projectKey: row.key,
      number: Number(row.number),
      title: row.title,
      done: Boolean(row.done),
      gone: Boolean(row.gone),
      sectionName: row.section_name ?? null,
    }));
  } catch (error) {
    logSoftFail(ctx.orgId, 'projects.tasksOfProjects', error);
    return [];
  }
});
