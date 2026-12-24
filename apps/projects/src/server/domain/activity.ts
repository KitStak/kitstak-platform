/**
 * The immutable activity log (pm.activity). EVERY mutation in the domain layer calls
 * `logActivity` inside its transaction with a dotted verb:
 *
 *   project.created | project.updated | project.archived | project.restored | project.deleted
 *   project.member_added | project.member_updated | project.member_removed
 *   task.created | task.updated (field + before/after) | task.moved | task.deleted | task.restored
 *   task.label_added | task.label_removed | task.dependency_added | task.dependency_removed
 *   task.link_added | task.link_removed | comment.added | comment.edited | comment.deleted
 *   attachment.added | attachment.document_linked | attachment.deleted | time.logged | status.* | section.* | label.* |
 *   field.* | milestone.* | goal.* | automation.* | automation.ran | form.submitted | view.*
 *
 * Programs (docs/programs/SPEC.md 4.10):
 *   program.created | program.updated | program.status_changed | program.archived | program.restored |
 *   program.deleted | program.copied | program.settings_changed | program.month_closed |
 *   program.month_reopened | program.update_posted | variant.created | variant.updated |
 *   variant.retired | variant.restored | variant.deleted | variant.kit_linked | attributes.changed |
 *   price_card.draft_created | price_card.version_published | price_card.version_replaced |
 *   price_card.unpublished | price_card.version_deleted | price_card.variant_rate_changed |
 *   price_card.review_requested | price_card.sent_back | one_time.added | one_time.updated |
 *   one_time.deleted | build.created (kept as task.created with after.kind 'build') | build.planned |
 *   build.updated | build.moved | build.split | build.closed_short | build.rate_override_set |
 *   build.output_logged | build.output_deleted | build.repriced | run.moved | run.cancelled |
 *   run.copied | run.closed | schedule.created | schedule.updated | schedule.paused |
 *   schedule.resumed | schedule.ended | schedule.generated | link.added | link.removed |
 *   program.pulse_job_linked | program.pulse_job_unlinked | calendar.updated
 *
 * Money in an activity row lives only under a `money` key (`before.money`, `after.money`,
 * `meta.money`); `toDTO` callers strip those keys for readers without `money:read` on the
 * activity's program.
 */
import 'server-only';
import { CRM_RECORD_NAME } from '@kitstak/db/crm-viewer';
import { and, desc, eq, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { activity, goals, projects, tasks } from '@/server/db/schema';
import { hiddenCrmTargets, type LinkTarget } from '@/server/integrations/crm-viewer';
import type { ActivityDTO } from '@/lib/types';
import { isoRequired, type DomainContext } from './_shared';
import {
  readsWorkspaceRows,
  requireProject,
  requireTask,
  visibleProjectIds,
  visibleProjectsWhere,
} from './access';
import { taskKey } from '@/lib/task-key';

export interface ActivityEntry {
  readonly verb: string;
  readonly entityType: string;
  readonly entityId?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly field?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly meta?: Record<string, unknown>;
}

/** Append one or more events. Call inside the mutation's transaction. */
export async function logActivity(
  executor: Executor,
  ctx: DomainContext,
  entries: ActivityEntry | readonly ActivityEntry[],
): Promise<void> {
  const list = Array.isArray(entries) ? entries : [entries as ActivityEntry];
  if (list.length === 0) return;
  await executor.insert(activity).values(
    list.map((entry) => ({
      orgId: ctx.orgId,
      projectId: entry.projectId ?? null,
      taskId: entry.taskId ?? null,
      actorId: ctx.actorKind === 'user' || ctx.actorKind === 'integration' ? ctx.userId : null,
      actorKind: ctx.actorKind,
      verb: entry.verb,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      field: entry.field ?? null,
      before: entry.before === undefined ? null : (entry.before as object),
      after: entry.after === undefined ? null : (entry.after as object),
      meta: entry.meta ?? {},
    })),
  );
}

/**
 * Older automation runs did not record destination projects. Their summaries and rule names
 * cannot be checked against current access, so only the status is shown.
 */
export function readableActivityMeta(verb: string, meta: Record<string, unknown>): Record<string, unknown> {
  return verb === 'automation.ran' && !Array.isArray(meta.targetProjectIds) ? { status: meta.status } : meta;
}

function toDTO(row: typeof activity.$inferSelect): ActivityDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    actorId: row.actorId,
    actorKind: row.actorKind,
    verb: row.verb,
    entityType: row.entityType,
    entityId: row.entityId,
    field: row.field,
    before: row.before,
    after: row.after,
    meta: readableActivityMeta(row.verb, row.meta),
    createdAt: isoRequired(row.createdAt),
  };
}

export interface ActivityPage {
  readonly items: readonly ActivityDTO[];
  /** Pass as `before` to load older events; null when exhausted. */
  readonly nextCursor: string | null;
}

/** Removes `money` keys from a JSON value (one level, as written by the program domain). */
function withoutMoney(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!('money' in (value as Record<string, unknown>))) return value;
  const { money: _money, ...rest } = value as Record<string, unknown>;
  void _money;
  return rest;
}

/** Strips money from rows of programs the reader may not see money on (4.10). */
export async function stripActivityMoney(
  ctx: DomainContext,
  items: readonly ActivityDTO[],
): Promise<ActivityDTO[]> {
  const projectIds = [
    ...new Set(items.map((item) => item.projectId).filter((id): id is string => Boolean(id))),
  ];
  if (projectIds.length === 0) return [...items];
  const { programIdsAmong, seesMoneyFor } = await import('./programs/access');
  const programs = await programIdsAmong(ctx, projectIds);
  if (programs.size === 0) return [...items];
  const allowed = await seesMoneyFor(ctx, [...programs]);
  return items.map((item) =>
    item.projectId && programs.has(item.projectId) && !allowed.has(item.projectId)
      ? {
          ...item,
          before: withoutMoney(item.before),
          after: withoutMoney(item.after),
          meta: withoutMoney(item.meta) as typeof item.meta,
        }
      : item,
  );
}

/** A copied program names its source only to people who can open the source (F-185). */
async function stripCopySource(ctx: DomainContext, items: readonly ActivityDTO[]): Promise<ActivityDTO[]> {
  const sourceOf = (item: ActivityDTO) =>
    item.verb === 'program.copied' ? (item.after as { readonly from?: unknown } | null)?.from : undefined;
  const keys = [...new Set(items.map(sourceOf).filter((key): key is string => typeof key === 'string'))];
  const open = keys.length
    ? await db
        .select({ key: projects.key })
        .from(projects)
        .where(and(visibleProjectsWhere(ctx, { kind: 'any' }), inArray(projects.key, keys)))
    : [];
  const readable = new Set<unknown>(open.map((row) => row.key));
  return items.map((item) => {
    const from = sourceOf(item);
    if (from === undefined || readable.has(from)) return item;
    const { from: _from, ...after } = item.after as Record<string, unknown>;
    void _from;
    return { ...item, after };
  });
}

/**
 * "This waits on OPS-4" names the other task only to people who can open it (F-190). The key is read
 * again because the task may have moved since; without it the event reads "another task".
 */
async function readableLinkedTasks(
  ctx: DomainContext,
  items: readonly ActivityDTO[],
): Promise<ActivityDTO[]> {
  const linkedTo = (item: ActivityDTO): string | undefined => {
    if (item.verb !== 'task.dependency_added') return undefined;
    const after = item.after as { readonly blockedBy?: string; readonly blocks?: string } | null;
    return after?.blockedBy ?? after?.blocks;
  };
  const ids = [...new Set(items.map(linkedTo).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return [...items];
  const rows = await db
    .select({ id: tasks.id, projectKey: projects.key, number: tasks.number })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        eq(tasks.orgId, ctx.orgId),
        inArray(tasks.id, ids),
        inArray(tasks.projectId, visibleProjectIds(ctx)),
      ),
    );
  const keys = new Map(rows.map((row) => [row.id, taskKey(row.projectKey, row.number)]));
  return items.map((item) => {
    const id = linkedTo(item);
    if (id === undefined) return item;
    const { key: _key, ...after } = item.after as Record<string, unknown>;
    void _key;
    const key = keys.get(id);
    return { ...item, after: key ? { ...after, key } : after };
  });
}

/** The parts of an event that can hold the name of a linked record. */
interface LinkEvent {
  readonly verb: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly meta: Record<string, unknown>;
}

const objectOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/** The record a task was created from, as the bridge stores it on the event. */
const createdFrom = (event: LinkEvent) =>
  event.verb === 'task.created' ? objectOf(objectOf(event.meta.createdFrom).target) : {};

function linkedTarget(event: LinkEvent): LinkTarget | null {
  const source = createdFrom(event);
  if (typeof source.type === 'string' && typeof source.id === 'string')
    return { type: source.type, id: source.id };
  if (event.verb !== 'task.link_added' && event.verb !== 'task.link_removed') return null;
  const link = objectOf(event.after ?? event.before);
  return typeof link.targetType === 'string' && typeof link.targetId === 'string'
    ? { type: link.targetType, id: link.targetId }
    : null;
}

/**
 * "Linked Northwind renewal" names a CRM record only to people the CRM would show it to (F-195).
 * Others read "linked CRM record". The record a task was created from follows the same rule.
 */
export async function readableCrmNames<T extends LinkEvent>(
  ctx: DomainContext,
  events: readonly T[],
): Promise<T[]> {
  const hidden = await hiddenCrmTargets(ctx, events.map(linkedTarget));
  const renamed = (value: unknown) =>
    value && typeof value === 'object' && 'title' in value ? { ...value, title: CRM_RECORD_NAME } : value;
  return events.map((event) => {
    if (!hidden(linkedTarget(event))) return event;
    // The title of the created task itself is in `after` and stays.
    if (event.verb === 'task.created')
      return {
        ...event,
        meta: {
          ...event.meta,
          createdFrom: { ...objectOf(event.meta.createdFrom), target: renamed(createdFrom(event)) },
        },
      };
    return { ...event, before: renamed(event.before), after: renamed(event.after) };
  });
}

/** What a reader may see of each event: no hidden money, and no name of a record they cannot open. */
async function readableActivity(ctx: DomainContext, items: readonly ActivityDTO[]): Promise<ActivityDTO[]> {
  const named = await stripCopySource(ctx, await stripActivityMoney(ctx, items));
  return readableCrmNames(ctx, await readableLinkedTasks(ctx, named));
}

/** History stays in the original project when a task moves. Check both locations
 * before pagination, including the two project keys stored on each move event. */
export async function visibleActivity(ctx: DomainContext): Promise<SQL> {
  // Check-ins can contain snapshots from several projects and have no projectId.
  const { visibleGoalsWhere } = await import('./goals');
  const readableGoals = db
    .select({ id: goals.id })
    .from(goals)
    .where(visibleGoalsWhere(ctx, { history: true }));
  const visible = visibleProjectsWhere(ctx, { kind: 'any' });
  const projectIds = sql`select ${projects.id} from ${projects} where ${visible}`;
  const projectKeys = sql`select ${projects.id}::text from ${projects} where ${visible}`;
  return sql`(
    (${activity.projectId} is null or ${activity.projectId} in (${projectIds}))
    and (${activity.entityType} <> 'goal' or ${inArray(activity.entityId, readableGoals)})
    and (${activity.taskId} is null or exists (
      select 1 from ${tasks}
       where ${tasks.id} = ${activity.taskId}
         and ${tasks.orgId} = ${ctx.orgId}
         and ${tasks.deletedAt} is null
         and ${tasks.projectId} in (${projectIds})
    ))
    and (${activity.verb} <> 'automation.ran' or not (${activity.meta} ? 'targetProjectIds') or (
      (${readsWorkspaceRows(ctx, 'automation:manage_global')} or ${activity.meta} ->> 'global' = 'false')
      and not exists (
        select from jsonb_array_elements_text(${activity.meta} -> 'targetProjectIds') dest(id)
         where dest.id is null or dest.id not in (${projectKeys})
      )
    ))
    and (${activity.verb} not in ('task.moved_project', 'build.moved') or (
      ${activity.before} ->> 'projectId' in (${projectKeys})
      and ${activity.after} ->> 'projectId' in (${projectKeys})
    ))
  )`;
}

async function page(
  where: SQL,
  before: string | undefined,
  limit: number,
  ctx: DomainContext,
): Promise<ActivityPage> {
  const conditions = before ? and(where, lt(activity.createdAt, new Date(before))) : where;
  const rows = await db
    .select()
    .from(activity)
    .where(and(conditions, await visibleActivity(ctx)))
    .orderBy(desc(activity.createdAt))
    .limit(limit + 1);
  const raw = rows.slice(0, limit).map(toDTO);
  const items = await readableActivity(ctx, raw);
  return { items, nextCursor: rows.length > limit ? (raw.at(-1)?.createdAt ?? null) : null };
}

export async function listProjectActivity(
  ctx: DomainContext,
  projectId: string,
  options: { readonly before?: string; readonly limit?: number; readonly verbs?: readonly string[] } = {},
): Promise<ActivityPage> {
  await requireProject(ctx, { id: projectId });
  const base = and(eq(activity.orgId, ctx.orgId), eq(activity.projectId, projectId)) as SQL;
  const where = options.verbs?.length ? (and(base, inArray(activity.verb, [...options.verbs])) as SQL) : base;
  return page(where, options.before, Math.min(options.limit ?? 50, 200), ctx);
}

export async function listTaskActivity(
  ctx: DomainContext,
  taskId: string,
  options: { readonly before?: string; readonly limit?: number } = {},
): Promise<ActivityPage> {
  await requireTask(ctx, taskId);
  return page(
    and(
      eq(activity.orgId, ctx.orgId),
      // The task's own events plus "added a subtask" (a child's task.created names its parent).
      or(
        eq(activity.taskId, taskId),
        and(eq(activity.verb, 'task.created'), sql`${activity.after} ->> 'parentTaskId' = ${taskId}`),
      ),
    ) as SQL,
    options.before,
    Math.min(options.limit ?? 100, 300),
    ctx,
  );
}

/** The actor's own recent activity (Home "Recently worked on"). */
export async function listMyActivity(ctx: DomainContext, limit = 30): Promise<readonly ActivityDTO[]> {
  const rows = await db
    .select()
    .from(activity)
    .where(and(eq(activity.orgId, ctx.orgId), eq(activity.actorId, ctx.userId), await visibleActivity(ctx)))
    .orderBy(desc(activity.createdAt))
    .limit(limit);
  return readableActivity(ctx, rows.map(toDTO));
}
