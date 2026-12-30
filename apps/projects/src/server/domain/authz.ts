/**
 * Projects' server checks through the central `authorize()` (T-08, @kitstak/permissions), deny by default. The org
 * role is the `projects.<role>` template; a project role is the `projects.project_<role>` template scoped to that
 * one project, so a role on one project never reaches another. Layer 1 is the plan gate each request runs first,
 * so it is passed as gated. Money on a program stays its own rule (`canReadMoney`).
 */
import 'server-only';
import { projectRoleAllows } from '@kitstak/pm-bridge/authorize';
import { projectReach } from '@kitstak/pm-bridge/permissions';
import { domainAccess } from '@kitstak/capabilities';
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/projects';
import { assignmentOf, unscopedAssignments } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import type { OrgAction, OrgRole, ProjectAction } from '@/lib/permissions';
import type { ProjectRole } from '@/lib/constants';

function assignment(templateId: string): RoleAssignment[] {
  const template = TEMPLATES.find((t) => t.id === templateId);
  return template ? [assignmentOf(template)] : [];
}

function allows(
  reader: { readonly orgId: string; readonly userId: string },
  assignments: readonly RoleAssignment[],
  action: OrgAction,
): boolean {
  const id = NAMES[action];
  if (!id) return false;
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments } as const;
  return domainAccess('projects', who, id, { orgId: reader.orgId }).allow;
}

/** May this org role do this workspace action? */
export function orgAllows(
  reader: {
    readonly orgId: string;
    readonly userId: string;
    readonly assignments?: readonly RoleAssignment[];
  },
  orgRole: OrgRole | null,
  action: OrgAction,
): boolean {
  if (!orgRole) return false;
  const grants = reader.assignments
    ? unscopedAssignments(reader.assignments)
    : assignment('projects.' + orgRole);
  return allows(reader, grants, action);
}

export { projectReach };

/** May this project role do this action on this project? The rule is shared: `@kitstak/pm-bridge/authorize`. */
export function projectAllows(
  reader: {
    readonly orgId: string;
    readonly userId: string;
    readonly assignments?: readonly RoleAssignment[];
  },
  projectId: string,
  role: ProjectRole | null,
  action: ProjectAction,
): boolean {
  const permission = NAMES[action];
  return permission ? projectRoleAllows(reader, projectId, role, permission) : false;
}

/** Undefined means the legacy reader. An empty Core result is a revocation.
 * Guest templates remain eligible for project relationships, never workspace-wide reads. */
export function admittedToProjects(grants: readonly RoleAssignment[] | undefined): boolean {
  const reach = projectReach(grants);
  if (reach === 'all' || reach.length) return true;
  return unscopedAssignments(grants ?? []).some(
    (grant) =>
      grant.app === 'projects' &&
      grant.permissions.some((permission) =>
        TEMPLATES.some((template) => !template.relation && template.permissions.includes(permission)),
      ),
  );
}
