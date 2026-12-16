import { sql, type SQL } from 'drizzle-orm';
import { implicitProjectReach, projectOrgRole, projectReach } from './permissions';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import { list, pmAvailability, queryOne, type BridgeExecutor } from './executor';
import {
  effectiveProjectRole,
  isProjectRole,
  parseOrgRole,
  type OrgRole,
  type ProjectRole,
} from './permissions';
import type { BridgeActor } from './types';

export type BridgeErrorCode = 'UNAVAILABLE' | 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION';

/** Plain-language error the host app can show as is (`message`) and map to an HTTP status (`code`). */
export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  readonly fields?: Readonly<Record<string, string>>;
  constructor(code: BridgeErrorCode, message: string, fields?: Readonly<Record<string, string>>) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.fields = fields;
  }
}

export function isBridgeError(error: unknown): error is BridgeError {
  return error instanceof Error && error.name === 'BridgeError' && 'code' in error;
}

/** The actor's org role from core.member (null = not a member / deactivated). */
export interface ProjectViewer {
  role: OrgRole;
  grants?: readonly RoleAssignment[];
}
export async function projectViewer(db: BridgeExecutor, actor: BridgeActor): Promise<ProjectViewer | null> {
  const row = await queryOne<{ role: string | null }>(
    db,
    sql`select role from core.member where organization_id = ${actor.orgId}::uuid and user_id = ${actor.userId}::uuid limit 1`,
  );
  const membership = parseOrgRole(row?.role ?? null);
  if (!membership) return null;
  const { usesCoreRoles, resolveAppAssignments } = await import('@kitstak/db/member-roles');
  if (!usesCoreRoles('projects')) return { role: membership };
  const grants = await resolveAppAssignments(db, { ...actor, app: 'projects' }, []);
  const reach = projectReach(grants);
  if (reach !== 'all' && !reach.length) return null;
  const role = projectOrgRole(grants, 'guest');
  return { role, grants };
}

/** Shared by the Projects domain and bridge queries, including Portal search. */
export function projectVisibility(viewer: ProjectViewer, id: SQL, visibility: SQL, related: SQL): SQL {
  const within = (reach: 'all' | string[]) =>
    reach === 'all' ? sql`true` : reach.length ? sql`${id} in ${list(reach)}` : sql`false`;
  const allowed = projectReach(viewer.grants);
  if (allowed !== 'all' && !allowed.length) return sql`false`;
  const admin = implicitProjectReach(viewer.grants, viewer.role, 'private');
  if (admin === 'all') return sql`true`;
  const org = implicitProjectReach(viewer.grants, viewer.role, 'org');
  const conditions = [related];
  if (admin.length) conditions.push(within(admin));
  if (org === 'all' || org.length) conditions.push(sql`(${visibility} = 'org' and ${within(org)})`);
  return sql`(${within(allowed)} and (${sql.join(conditions, sql` or `)}))`;
}

export function visibleProjects(viewer: OrgRole | ProjectViewer, userId: string): SQL {
  const related = sql`exists (select 1 from pm.project_members vm where vm.project_id = p.id and vm.user_id = ${userId}::uuid) or p.owner_id = ${userId}::uuid`;
  const access = projectVisibility(
    typeof viewer === 'string' ? { role: viewer } : viewer,
    sql`p.id`,
    sql`p.visibility`,
    related,
  );
  return sql`p.deleted_at is null and ${access}`;
}

export interface ProjectRow {
  readonly id: string;
  readonly org_id: string;
  readonly key: string;
  readonly name: string;
  readonly visibility: string;
  readonly owner_id: string | null;
  readonly archived: boolean;
  readonly is_template: boolean;
  readonly member_role: string | null;
  /** `project` or `program` (always `project` on a database older than Projects 0006). */
  readonly kind: 'project' | 'program';
}

/** Loads a live project in the actor's org and the actor's effective role on it. */
export async function projectAccess(
  db: BridgeExecutor,
  actor: BridgeActor,
  projectId: string,
  viewer?: ProjectViewer | null,
  permission = 'projects.projects.update',
): Promise<{ project: ProjectRow; role: ProjectRole | null }> {
  const current = viewer === undefined ? await projectViewer(db, actor) : viewer;
  if (!current) throw new BridgeError('FORBIDDEN', 'You do not have access to Projects.');
  const role = projectOrgRole(current.grants, current.role, projectId);
  const reach = projectReach(current.grants);
  if (reach !== 'all' && !reach.includes(projectId))
    throw new BridgeError('NOT_FOUND', 'That project no longer exists.');
  const allowed = projectReach(current.grants, permission);
  if (allowed !== 'all' && !allowed.includes(projectId))
    throw new BridgeError('FORBIDDEN', 'You cannot change this project.');
  const { kinds } = await pmAvailability(db);
  const project = await queryOne<ProjectRow>(
    db,
    sql`select p.id, p.org_id, p.key, p.name, p.visibility, p.owner_id, p.archived_at is not null as archived, p.is_template,
               ${kinds ? sql`p.kind` : sql`'project'`} as kind,
               (select m.role from pm.project_members m where m.project_id = p.id and m.user_id = ${actor.userId}::uuid) as member_role
          from pm.projects p
         where p.id = ${projectId}::uuid and p.org_id = ${actor.orgId}::uuid and p.deleted_at is null`,
  );
  if (!project) throw new BridgeError('NOT_FOUND', 'That project no longer exists.');
  const effective = effectiveProjectRole({
    orgRole: role,
    memberRole: isProjectRole(project.member_role) ? project.member_role : null,
    visibility: project.visibility,
    isProjectOwner: project.owner_id === actor.userId,
  });
  if (!effective) throw new BridgeError('NOT_FOUND', 'That project no longer exists.');
  return { project, role: effective };
}
