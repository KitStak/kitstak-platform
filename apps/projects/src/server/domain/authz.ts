/**
 * Projects' server checks through the central `authorize()` (T-08, @kitstak/permissions), deny by default. The org
 * role is the `projects.<role>` template; a project role is the `projects.project_<role>` template scoped to that
 * one project, so a role on one project never reaches another. Layer 1 is the plan gate each request runs first,
 * so it is passed as gated. Money on a program stays its own rule (`canReadMoney`).
 */
import 'server-only';
import { projectReach } from '@kitstak/pm-bridge/permissions';
import { domainAccess } from '@kitstak/capabilities';
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/projects';
import { assignmentOf, unscopedAssignments } from '@kitstak/permissions/effective';
import type { RoleAssignment, Scopes } from '@kitstak/permissions/types';
import type { OrgAction, OrgRole, ProjectAction } from '@/lib/permissions';
import type { ProjectRole } from '@/lib/constants';

function assignment(templateId: string, scopes?: Scopes): RoleAssignment[] {
  const template = TEMPLATES.find((t) => t.id === templateId);
  return template ? [assignmentOf(template, scopes)] : [];
}

function allows(
  reader: { readonly orgId: string; readonly userId: string },
  assignments: readonly RoleAssignment[],
  action: OrgAction | ProjectAction,
  scope?: Readonly<Record<string, string>>,
): boolean {
  const id = NAMES[action];
  if (!id) return false;
  const who = { kind: 'session', orgId: reader.orgId, userId: reader.userId, assignments } as const;
  return domainAccess('projects', who, id, { orgId: reader.orgId, ...(scope ? { scope } : {}) }).allow;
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

// A live Projects template permits record access through the project relationship.
// A custom role must explicitly grant read. Neither can escape its own project scopes.
const baseRole = (grant: RoleAssignment) =>
  grant.app === 'projects' && TEMPLATES.some((t) => t.id === grant.role && !t.relation);
export { projectReach };

/** May this project role do this action on this project? */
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
  if (!role) return false;
  const reach = projectReach(reader.assignments);
  if (reach !== 'all' && !reach.includes(projectId)) return false;
  const relation = projectReach(reader.assignments?.filter(baseRole));
  const held =
    relation === 'all' || relation.includes(projectId)
      ? assignment('projects.project_' + role, { project: [projectId] })
      : [];
  // A project assignment augments the relation only after the caller verified visibility.
  if (reader.assignments) held.push(...unscopedAssignments(reader.assignments, { project: [projectId] }));
  return allows(reader, held, action, { project: projectId });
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
