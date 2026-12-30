/**
 * Authoritative permission checks. Every domain read/write that touches a project goes through
 * `requireProject` / `requireTask` (or filters lists with `visibleProjectsWhere`). Rules live in
 * src/lib/permissions.ts (pure, unit tested).
 */
import 'server-only';
import { projectVisibility } from '@kitstak/pm-bridge';
import { projectOrgRole } from '@kitstak/pm-bridge/permissions';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { projectMembers, projects, tasks, type Project, type Task } from '@/server/db/schema';
import { forbidden, notFound } from '@/server/errors';
import { orgAllows, projectAllows, projectReach } from './authz';
import {
  effectiveProjectRole,
  projectCapabilities,
  type OrgAction,
  type ProjectAction,
} from '@/lib/permissions';
import type { ProjectKind, ProjectRole } from '@/lib/constants';
import type { Capabilities } from '@/lib/types';
import type { DomainContext } from './_shared';

export interface ProjectAccess {
  readonly project: Project;
  readonly role: ProjectRole;
  readonly capabilities: Capabilities;
}

export interface TaskAccess extends ProjectAccess {
  readonly task: Task;
}

export type ProjectRefInput = { readonly id: string } | { readonly key: string };

/** Which containers a read or write may touch. `'any'` means projects and programs. */
export type KindFilter = ProjectKind | 'any';

export interface RequireProjectOptions {
  /** Default `'any'`, so links, comments, files and time keep working on programs. */
  readonly kind?: KindFilter;
}

// Unlinked workspace rows are not part of a project-specific grant.
export function readsWorkspaceRows(
  ctx: DomainContext,
  action: 'space:manage' | 'goal:manage' | 'dashboard:manage' | 'automation:manage_global',
): boolean {
  return (
    ctx.actorKind !== 'user' ||
    projectOrgRole(ctx.assignments, ctx.orgRole) !== 'guest' ||
    orgAllows(ctx, ctx.orgRole, action)
  );
}

export function requireOrg(ctx: DomainContext, action: OrgAction): void {
  // The central check (T-08): deny by default, through `authorize()` in @kitstak/permissions.
  if (!orgAllows(ctx, ctx.orgRole, action)) throw forbidden();
}

async function memberRole(
  executor: Executor,
  projectId: string,
  userId: string,
): Promise<ProjectRole | null> {
  const [row] = await executor
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  return row?.role ?? null;
}

/** The role without the member lookup: `explicit` is the actor's own row in `project_members`, if any. */
function roleWithMember(
  ctx: DomainContext,
  project: Project,
  explicit: ProjectRole | null,
): ProjectRole | null {
  return effectiveProjectRole({
    orgRole: projectOrgRole(ctx.assignments, ctx.orgRole, project.id),
    memberRole: explicit,
    visibility: project.visibility,
    isProjectOwner: project.ownerId === ctx.userId,
  });
}

/** Null when the row is outside the actor's org or reach, `'owner'` for a non-user actor, else undefined. */
function fixedRole(ctx: DomainContext, project: Project): ProjectRole | null | undefined {
  if (project.orgId !== ctx.orgId) return null;
  if (ctx.actorKind !== 'user') return 'owner';
  const reach = projectReach(ctx.assignments);
  if (reach !== 'all' && !reach.includes(project.id)) return null;
  return undefined;
}

/** Role of the actor on a loaded project row (null = no access). */
export async function roleForProject(
  ctx: DomainContext,
  project: Project,
  executor: Executor = db,
): Promise<ProjectRole | null> {
  const fixed = fixedRole(ctx, project);
  if (fixed !== undefined) return fixed;
  return roleWithMember(ctx, project, await memberRole(executor, project.id, ctx.userId));
}

/** `roleForProject` for many loaded rows with one member query, in the order of `rows`. */
export async function rolesForProjects(
  ctx: DomainContext,
  rows: readonly Project[],
  executor: Executor = db,
): Promise<(ProjectRole | null)[]> {
  const fixed = rows.map((row) => fixedRole(ctx, row));
  const lookup = rows.filter((_, index) => fixed[index] === undefined).map((row) => row.id);
  const members =
    lookup.length === 0
      ? []
      : await executor
          .select({ projectId: projectMembers.projectId, role: projectMembers.role })
          .from(projectMembers)
          .where(and(inArray(projectMembers.projectId, lookup), eq(projectMembers.userId, ctx.userId)));
  const explicit = new Map(members.map((member) => [member.projectId, member.role]));
  return rows.map((row, index) => {
    const known = fixed[index];
    return known !== undefined ? known : roleWithMember(ctx, row, explicit.get(row.id) ?? null);
  });
}

async function loadProject(
  executor: Executor,
  ctx: DomainContext,
  ref: ProjectRefInput,
  kind: KindFilter = 'any',
): Promise<Project | null> {
  const where =
    'id' in ref
      ? and(eq(projects.id, ref.id), eq(projects.orgId, ctx.orgId), isNull(projects.deletedAt))
      : and(
          eq(projects.key, ref.key.toUpperCase()),
          eq(projects.orgId, ctx.orgId),
          isNull(projects.deletedAt),
        );
  const [row] = await executor.select().from(projects).where(where);
  if (!row) return null;
  if (kind !== 'any' && row.kind !== kind) return null;
  return row;
}

/** Load a live project the actor can see, checking `action`. Throws NOT_FOUND / FORBIDDEN. */
export async function requireProject(
  ctx: DomainContext,
  ref: ProjectRefInput,
  action: ProjectAction = 'project:read',
  executor: Executor = db,
  options: RequireProjectOptions = {},
): Promise<ProjectAccess> {
  const kind = options.kind ?? 'any';
  const project = await loadProject(executor, ctx, ref, kind);
  // A hidden record reads the same as one that does not exist (F-230).
  const missing = kind === 'program' ? 'That program' : 'That project';
  if (!project) throw notFound(missing);
  const role = await roleForProject(ctx, project, executor);
  if (!role) throw notFound(missing);
  if (!projectAllows(ctx, project.id, role, action)) throw forbidden(forbiddenMessage(action));
  return { project, role, capabilities: projectCapabilities(role) };
}

/** Load a live task (and its project) the actor can see, checking `action`. */
export async function requireTask(
  ctx: DomainContext,
  taskId: string,
  action: ProjectAction = 'project:read',
  executor: Executor = db,
): Promise<TaskAccess> {
  const [task] = await executor
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, ctx.orgId), isNull(tasks.deletedAt)));
  if (!task) throw notFound('That task');
  const access = await requireProject(ctx, { id: task.projectId }, action, executor);
  return { ...access, task };
}

/**
 * WHERE fragment selecting the live projects the actor can see (lists, search, My Work).
 * Mirrors `effectiveProjectRole`: admins see everything; members/viewers see org-visible projects
 * plus private ones they belong to; guests only see projects they were added to.
 * `kind` defaults to `'project'` (docs/programs/SPEC.md 4.1): program surfaces pass `'program'`,
 * cross work places (My Work, search tasks, links) pass `'any'`.
 */
export function visibleProjectsWhere(ctx: DomainContext, options: { readonly kind?: KindFilter } = {}): SQL {
  const kind = options.kind ?? 'project';
  const live = and(eq(projects.orgId, ctx.orgId), isNull(projects.deletedAt)) as SQL;
  const base = kind === 'any' ? live : (and(live, eq(projects.kind, kind)) as SQL);
  if (ctx.actorKind !== 'user') return base;
  const related = sql`exists (select 1 from ${projectMembers} pm_m where pm_m.project_id = "pm"."projects"."id" and pm_m.user_id = ${ctx.userId}) or ${projects.ownerId} = ${ctx.userId}`;
  const access = projectVisibility(
    { role: ctx.orgRole, grants: ctx.assignments },
    sql`${projects.id}`,
    sql`${projects.visibility}`,
    related,
  );
  return and(base, access) as SQL;
}

/** Reusable subqueries for references stored outside a project's own tables. */
export function visibleProjectIds(ctx: DomainContext) {
  return db
    .select({ id: projects.id })
    .from(projects)
    .where(visibleProjectsWhere(ctx, { kind: 'any' }));
}

export function visibleTaskIds(ctx: DomainContext) {
  return db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, ctx.orgId),
        isNull(tasks.deletedAt),
        inArray(tasks.projectId, visibleProjectIds(ctx)),
      ),
    );
}

function forbiddenMessage(action: ProjectAction): string {
  switch (action) {
    case 'project:delete':
      return 'Only project owners can delete a project.';
    case 'project:manage_members':
      return 'Only project owners can change who is on this project.';
    case 'comment:create':
    case 'file:upload':
      return 'You can view this project but not comment on it.';
    default:
      return 'You can view this project but not change it. Ask a project owner for edit access.';
  }
}
