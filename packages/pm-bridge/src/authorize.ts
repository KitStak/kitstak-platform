/**
 * What a project role allows, through the central `authorize()` (@kitstak/permissions). Projects itself asks here
 * (`apps/projects/src/server/domain/authz.ts`), and so does an app that changes something Projects guards, such as
 * Pulse when it links a job to a program (F-257). A project role is the `projects.project_<role>` template scoped to
 * that one project, so a role on one project never reaches another.
 */
import { sql } from 'drizzle-orm';
import { domainAccess } from '@kitstak/capabilities';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import { TEMPLATES } from '@kitstak/permissions/apps/projects';
import { assignmentOf, unscopedAssignments } from '@kitstak/permissions/effective';
import { projectViewer } from './access';
import { list, rowsOf, type BridgeExecutor } from './executor';
import {
  effectiveProjectRole,
  isProjectRole,
  projectOrgRole,
  projectReach,
  type ProjectRole,
} from './permissions';
import type { BridgeActor } from './types';

/** A live Projects template, not a relation: it lets the project relationship count. */
const baseRole = (grant: RoleAssignment): boolean =>
  grant.app === 'projects' && TEMPLATES.some((t) => t.id === grant.role && !t.relation);

/**
 * May this project role use `permission` (a registry id) on this project? A live Projects template permits record
 * access through the project relationship. A custom role must grant the permission itself. Neither can leave its own
 * project scopes. The caller has already checked that the person can see the project (`role` is null when not).
 */
export function projectRoleAllows(
  reader: {
    readonly orgId: string;
    readonly userId: string;
    readonly assignments?: readonly RoleAssignment[];
  },
  projectId: string,
  role: ProjectRole | null,
  permission: string,
): boolean {
  if (!role) return false;
  const reach = projectReach(reader.assignments);
  if (reach !== 'all' && !reach.includes(projectId)) return false;
  const relation = projectReach(reader.assignments?.filter(baseRole));
  const template = TEMPLATES.find((t) => t.id === 'projects.project_' + role);
  const held: RoleAssignment[] =
    template && (relation === 'all' || relation.includes(projectId))
      ? [assignmentOf(template, { project: [projectId] })]
      : [];
  // A project assignment augments the relation only after the caller verified visibility.
  if (reader.assignments) held.push(...unscopedAssignments(reader.assignments, { project: [projectId] }));
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments: held } as const;
  return domainAccess('projects', who, permission, { orgId: reader.orgId, scope: { project: projectId } })
    .allow;
}

/** Which of these live projects or programs the person can open and use `permission` on. */
export async function projectsAllowing(
  db: BridgeExecutor,
  actor: BridgeActor,
  ids: readonly string[],
  permission: string,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const viewer = await projectViewer(db, actor);
  if (!viewer) return new Set();
  const found = rowsOf<{
    id: string;
    visibility: string;
    owner_id: string | null;
    member_role: string | null;
  }>(
    await db.execute(
      sql`select p.id::text as id, p.visibility, p.owner_id::text as owner_id,
                 (select m.role from pm.project_members m where m.project_id = p.id and m.user_id = ${actor.userId}::uuid) as member_role
            from pm.projects p
           where p.org_id = ${actor.orgId}::uuid and p.deleted_at is null and p.id in ${list([...ids])}`,
    ),
  );
  const reader = { orgId: actor.orgId, userId: actor.userId, assignments: viewer.grants };
  return new Set(
    found
      .filter((row) => {
        const role = effectiveProjectRole({
          orgRole: projectOrgRole(viewer.grants, viewer.role, row.id),
          memberRole: isProjectRole(row.member_role) ? row.member_role : null,
          visibility: row.visibility,
          isProjectOwner: row.owner_id === actor.userId,
        });
        return projectRoleAllows(reader, row.id, role, permission);
      })
      .map((row) => row.id),
  );
}
