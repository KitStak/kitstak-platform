import { isSuspendedMembership } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/db/member-roles';
/**
 * Project access rules, mirrored from apps/projects/src/lib/permissions.ts (keep in lockstep;
 * both are unit tested). Org role comes from core.member, project role from pm.project_members.
 *
 *  - org owner/admin, or the project's owner → project owner
 *  - org-visible project: member → editor, viewer → commenter, guest → no implicit access
 *  - private project: explicit members only
 *  - an explicit role never lowers the implicit one
 */

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer' | 'guest';
export type ProjectRole = 'owner' | 'editor' | 'commenter' | 'viewer';

const ORG_RANK: Readonly<Record<OrgRole, number>> = { owner: 5, admin: 4, member: 3, viewer: 2, guest: 1 };
const PROJECT_RANK: Readonly<Record<ProjectRole, number>> = { owner: 4, editor: 3, commenter: 2, viewer: 1 };

/** Better Auth stores roles as a comma list ("admin,member"); CRM prefixes deactivated members. */
export function parseOrgRole(raw: string | null | undefined): OrgRole | null {
  if (!raw || isSuspendedMembership(raw)) return null;
  let best: OrgRole | null = null;
  for (const part of raw.split(',')) {
    const role = part.trim() as OrgRole;
    if (!Object.hasOwn(ORG_RANK, role)) continue;
    if (!best || ORG_RANK[role] > ORG_RANK[best]) best = role;
  }
  return best;
}

const IMPLICIT: Readonly<Record<OrgRole, ProjectRole | null>> = {
  owner: 'owner',
  admin: 'owner',
  member: 'editor',
  viewer: 'commenter',
  guest: null,
};

export function effectiveProjectRole(input: {
  readonly orgRole: OrgRole | null;
  readonly memberRole: ProjectRole | null;
  readonly visibility: string;
  readonly isProjectOwner: boolean;
}): ProjectRole | null {
  const { orgRole, memberRole, visibility, isProjectOwner } = input;
  if (!orgRole) return null;
  if (orgRole === 'owner' || orgRole === 'admin' || isProjectOwner) return 'owner';
  const implicit = visibility === 'org' ? IMPLICIT[orgRole] : null;
  if (!memberRole) return implicit;
  if (!implicit) return memberRole;
  return PROJECT_RANK[memberRole] >= PROJECT_RANK[implicit] ? memberRole : implicit;
}

/** Editors and above add tasks and links. */
export function canEditProject(role: ProjectRole | null): boolean {
  return role !== null && PROJECT_RANK[role] >= PROJECT_RANK.editor;
}

export function isProjectRole(value: unknown): value is ProjectRole {
  return typeof value === 'string' && Object.hasOwn(PROJECT_RANK, value);
}

/**
 * Who may see program money (docs/programs/SPEC.md A10 and 8.1), mirrored from
 * `apps/projects/src/lib/permissions.ts`. Both copies are tested against the shared case table
 * `MONEY_READ_CASES` in `@kitstak/db/programs`, so CRM and WMS panels hide money for exactly
 * the people Projects hides it for.
 *
 *  - org owners and admins always see money
 *  - the program's owner sees money (not a guest)
 *  - anyone else needs an EXPLICIT program role (pm.project_members) at or above the program's
 *    `money_min_role`; the implicit editor role of an org member never counts
 *  - guests and non members never see money
 */
export function canSeeProgramMoney(input: {
  readonly orgRole: OrgRole | null;
  readonly memberRole: ProjectRole | null;
  readonly isProjectOwner?: boolean;
  readonly moneyMinRole: ProjectRole;
}): boolean {
  const { orgRole, memberRole, isProjectOwner, moneyMinRole } = input;
  if (!orgRole || orgRole === 'guest') return false;
  if (orgRole === 'owner' || orgRole === 'admin') return true;
  if (isProjectOwner) return true;
  if (!memberRole) return false;
  return PROJECT_RANK[memberRole] >= PROJECT_RANK[moneyMinRole];
}

function templateRole(grant: RoleAssignment): OrgRole | null {
  if (grant.app !== 'projects' || !grant.role.startsWith('projects.')) return null;
  const role = grant.role.slice('projects.'.length);
  return Object.hasOwn(ORG_RANK, role) ? (role as OrgRole) : null;
}

/** Without a project ID only unrestricted templates count toward workspace privileges. */
export function projectOrgRole(
  grants: readonly RoleAssignment[] | undefined,
  legacy: OrgRole,
  projectId?: string,
): OrgRole {
  if (!grants) return legacy;
  let best: OrgRole = 'guest';
  for (const grant of grants) {
    const role = templateRole(grant);
    if (!role || ORG_RANK[role] <= ORG_RANK[best]) continue;
    const reach = projectReach([grant]);
    if (reach === 'all' || (projectId && reach.includes(projectId))) best = role;
  }
  return best;
}

/** Projects where the template alone gives access, before checking owner or explicit membership. */
export function implicitProjectReach(
  grants: readonly RoleAssignment[] | undefined,
  legacy: OrgRole,
  visibility: 'org' | 'private',
): 'all' | string[] {
  const minimum = visibility === 'private' ? ORG_RANK.admin : ORG_RANK.viewer;
  if (!grants) return ORG_RANK[legacy] >= minimum ? 'all' : [];
  return projectReach(grants.filter((g) => ORG_RANK[templateRole(g) ?? 'guest'] >= minimum));
}

/** Matching a project relationship needs a live base template or an explicit custom grant.
 * Unmigrated sessions supply undefined. An empty set means access was revoked. */
export function projectReach(
  grants: readonly RoleAssignment[] | undefined,
  permission = 'projects.projects.read',
): 'all' | string[] {
  if (!grants) return 'all';
  const ids = new Set<string>();
  for (const g of grants) {
    if (g.app !== 'projects') continue;
    const base = templateRole(g);
    if (!base && !g.permissions.includes(permission)) continue;
    if (Object.entries(g.scopes ?? {}).some(([key, value]) => key !== 'project' && value !== 'all')) continue;
    const scope = g.scopes?.project;
    if (scope === 'all') return 'all';
    for (const id of scope ?? []) ids.add(id);
  }
  return [...ids];
}
export function projectFieldVisible(grants: readonly RoleAssignment[] | undefined, id: string) {
  if (grants?.some((g) => g.app === 'projects' && g.denies?.includes('projects.money'))) return false;
  return ['projects.projects.read', 'projects.money.read'].every((permission) => {
    const reach = projectReach(grants, permission);
    return reach === 'all' || reach.includes(id);
  });
}
