import 'server-only';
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

export async function portalAllows(org: Organization, userId: string, permission: string) {
  return (await access(org, userId)).can(permission);
}
