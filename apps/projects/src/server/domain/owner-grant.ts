/**
 * The common rule for sensitive permissions (AZ-22, `@kitstak/permissions/sensitive`) on the project owner role.
 * A project owner holds four sensitive permissions on that project (delete, share, publish prices, close a
 * month), so making someone else an owner is a sensitive grant: only a project owner who is an organization
 * owner or admin, signed in recently, and never a token, an automation or an integration.
 *
 * Enforced while Projects reads Core roles (`usesCoreRoles('projects')`), like the role editors of Pulse, Crew
 * and Ledger. Under the earlier role model a project owner who is a plain member may still hand the role on;
 * `docs/architecture/PERMISSION_REGISTRY.md` section 5.7 lists that as an open item. The person who makes a
 * project owns it without a grant.
 */
import 'server-only';
import { usesCoreRoles } from '@kitstak/db/member-roles';
import { TEMPLATES } from '@kitstak/permissions/apps/projects';
import { assignmentOf, unscopedAssignments } from '@kitstak/permissions/effective';
import { refusalMessage, sensitiveGrantRefusal } from '@kitstak/permissions/sensitive';
import type { RoleAssignment } from '@kitstak/permissions/types';
import type { ProjectRole } from '@/lib/constants';
import { forbidden } from '@/server/errors';
import type { DomainContext } from './_shared';

const template = (role: ProjectRole) => TEMPLATES.find((t) => t.id === 'projects.project_' + role);

/**
 * Throws FORBIDDEN unless the actor may give `grants` on this project. `heldRole` is the actor's own role on the
 * project (`owner` for a project they are making). Roles other than owner hold nothing sensitive and pass.
 */
export function assertOwnerGrant(
  ctx: DomainContext,
  projectId: string | null,
  heldRole: ProjectRole,
  grants: readonly { readonly userId: string; readonly role: ProjectRole }[],
): void {
  if (!usesCoreRoles('projects')) return;
  // The owner template is the registry's record of what a project owner holds. A role is matched to it, not named.
  const owner = template('owner');
  if (!grants.some((grant) => template(grant.role) === owner && grant.userId !== ctx.userId)) return;
  if (ctx.actorKind !== 'user') throw forbidden(refusalMessage({ code: 'token' }));
  const held = template(heldRole);
  if (!owner || !held) throw forbidden();
  const scopes = projectId ? { project: [projectId] } : undefined;
  const assignments: RoleAssignment[] = [
    assignmentOf(held, scopes),
    ...unscopedAssignments(ctx.assignments ?? [], scopes),
  ];
  const admin = (ctx.coreAssignments ?? []).some(
    (grant) => (grant.role === 'core.owner' || grant.role === 'core.admin') && grant.permissions.length > 0,
  );
  const refusal = sensitiveGrantRefusal(
    {
      principal: { kind: 'session', orgId: ctx.orgId, userId: ctx.userId, assignments },
      appOwner: heldRole === 'owner',
      orgOwnerOrAdmin: admin,
      signedInAt: ctx.signedInAt ?? null,
    },
    { app: 'projects', permissions: owner.permissions, makesOwner: true },
  );
  if (refusal)
    throw forbidden(
      refusal.code === 'owner_only'
        ? 'Only a project owner can make someone a project owner.'
        : refusal.code === 'sensitive_needs_owner_or_admin'
          ? 'Only an organization owner or admin can make someone a project owner.'
          : refusal.code === 'sensitive_needs_fresh_session'
            ? 'To make someone a project owner, sign in again first.'
            : refusalMessage(refusal),
    );
}
