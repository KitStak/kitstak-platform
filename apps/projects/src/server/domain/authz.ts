/**
 * Projects' server checks through the central `authorize()` (T-08, @kitstak/permissions), deny by default. The org
 * role is the `projects.<role>` template; a project role is the `projects.project_<role>` template scoped to that
 * one project, so a role on one project never reaches another. Layer 1 is the plan gate each request runs first,
 * so it is passed as gated. Money on a program stays its own rule (`canReadMoney`).
 */
import 'server-only';
import { authorize } from '@kitstak/permissions';
import { NAMES, TEMPLATES } from '@kitstak/permissions/apps/projects';
import { assignmentOf } from '@kitstak/permissions/effective';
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
  return authorize(who, id, { orgId: reader.orgId, ...(scope ? { scope } : {}) }, { entitlements: 'gated' })
    .allow;
}

/** May this org role do this workspace action? */
export function orgAllows(
  reader: { readonly orgId: string; readonly userId: string },
  orgRole: OrgRole | null,
  action: OrgAction,
): boolean {
  return orgRole ? allows(reader, assignment('projects.' + orgRole), action) : false;
}

/** May this project role do this action on this project? */
export function projectAllows(
  reader: { readonly orgId: string; readonly userId: string },
  projectId: string,
  role: ProjectRole | null,
  action: ProjectAction,
): boolean {
  if (!role) return false;
  const held = assignment('projects.project_' + role, { project: [projectId] });
  return allows(reader, held, action, { project: projectId });
}
