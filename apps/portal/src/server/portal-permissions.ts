import 'server-only';
import { canAccess } from '@kitstak/capabilities';
import { disabledFeatures } from '@kitstak/entitlements';
import type { Principal } from '@kitstak/permissions';
import { coreAccess } from '@kitstak/db/member-roles';
import { membershipRoles } from '@/lib/org-permissions';
import { db } from './db';
import type { OrgSummary } from './orgs';

type Organization = Pick<OrgSummary, 'id' | 'roleString'>;

/** Only session-derived ids. Resolve per request so removing a grant takes effect immediately. */
async function access(org: Organization, userId: string) {
  return coreAccess(db, org.id, userId, membershipRoles(org.roleString));
}

export async function portalAssignments(org: Organization, userId: string) {
  return (await access(org, userId)).assignments;
}

// Core and Portal have no paid module. A valid membership still needs both
// an enabled capability and its own grants. Product permissions require a product gate.
export function portalGrant(
  principal: Principal,
  orgId: string,
  disabled: ReadonlySet<string>,
  permission: string,
) {
  if (principal.kind !== 'session' || !principal.userId) return false;
  return canAccess(
    { orgId, entitlements: {}, settings: Object.fromEntries([...disabled].map((id) => [id, false])) },
    { principal, apps: [] },
    { permission },
    { orgId },
  ).allow;
}

export async function portalAllows(org: Organization, userId: string, permission: string) {
  if (!userId || !org.id) return false;
  const assignments = await portalAssignments(org, userId);
  if (!assignments.length) return false;
  return portalGrant(
    { kind: 'session', orgId: org.id, userId, assignments },
    org.id,
    await disabledFeatures(db, org.id),
    permission,
  );
}
