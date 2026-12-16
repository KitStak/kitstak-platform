/**
 * Who a person is in Pulse. One rule, shared by every app (docs/pulse/SPEC.md section 3).
 * A person's role is the first of these that applies:
 *   1. their explicit row in `pulse.member_roles`,
 *   2. their organization role (members get `pulse.settings.default_member_role`).
 * A role in another app never gives a Pulse role (T-08, PR-5, closing the WMS user row step of
 * #237). `pulseRoleFromWmsUser` is kept as a mapping only; nothing calls it to give access.
 * What a role may do comes from KitStak's central role templates (`@kitstak/permissions`):
 * `pulse.<role>`, plus `pulse.sees_money` for the per person switch. `resolveAccess` is the pure half.
 */
import { holds, isSuspendedMembership } from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { sql } from 'drizzle-orm';
import { queryOne, type BridgeExecutor } from './executor';
import { pulsePermission, pulsePermissions, pulseGrants } from './permissions';
import { PULSE_ROLES, type PulseAccess, type PulseReader, type PulseRole } from './types';

export function isPulseRole(value: unknown): value is PulseRole {
  return typeof value === 'string' && (PULSE_ROLES as readonly string[]).includes(value);
}

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer' | 'guest';
const ORG_RANK: Readonly<Record<OrgRole, number>> = { owner: 5, admin: 4, member: 3, viewer: 2, guest: 1 };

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

/**
 * A warehouse user row to the Pulse role it would match. Kept for a later suggestion on People and
 * roles; it never gives access (PR-5) and no access check calls it. `null` means no match.
 */
export function pulseRoleFromWmsUser(row: {
  readonly userType: string | null;
  readonly role: string | null;
  readonly isApiUser: boolean;
}): PulseRole | null {
  if (row.isApiUser) return 'none';
  const userType = (row.userType ?? '').toLowerCase();
  const role = (row.role ?? '').toLowerCase();
  if (userType === 'client') return 'none';
  if (userType === 'owner' || role === 'admin') return 'admin';
  if (role === 'manager') return 'manager';
  if (role === 'operator') return 'supervisor';
  if (role === 'viewer' && userType === 'operation') return 'viewer';
  return null;
}

/** Step 2: the organization role alone. */
export function pulseRoleFromOrgRole(
  orgRole: OrgRole | null | undefined,
  defaultMemberRole: PulseRole = 'none',
): PulseRole {
  if (orgRole === 'owner') return 'owner';
  if (orgRole === 'admin') return 'admin';
  if (orgRole === 'member') return defaultMemberRole;
  return 'none';
}

export interface AccessInputs {
  readonly explicit: { readonly role: string; readonly seesMoney: boolean } | null;
  readonly orgRole: OrgRole | null;
  readonly defaultMemberRole: PulseRole;
}

/** The whole resolver as one pure function. */
export function resolveAccess(input: AccessInputs): PulseAccess {
  const explicitRole = input.explicit && isPulseRole(input.explicit.role) ? input.explicit.role : null;
  const moneySwitch = Boolean(input.explicit?.seesMoney);
  const role = explicitRole ?? pulseRoleFromOrgRole(input.orgRole, input.defaultMemberRole);
  const held = pulsePermissions(role, moneySwitch);
  return {
    role,
    source: explicitRole ? 'explicit' : 'org',
    seesMoney: held.has(pulsePermission('canSeeMoney')),
    seesWages: held.has(pulsePermission('canSeeWages')),
    canLog: held.has(pulsePermission('production:log')),
    canManageJobs: held.has(pulsePermission('job:manage')),
  };
}

export const NO_ACCESS: PulseAccess = {
  role: 'none',
  source: 'org',
  seesMoney: false,
  seesWages: false,
  canLog: false,
  canManageJobs: false,
};

/**
 * The person's Pulse access in this organization. A person who is not a member of the
 * organization has no access. Never throws: any error reads as "no access".
 */
export async function resolvePulseAccess(db: BridgeExecutor, who: PulseReader): Promise<PulseAccess> {
  try {
    const row = await queryOne<{
      org_role: string | null;
      pulse_role: string | null;
      sees_money: boolean | null;
      default_member_role: string | null;
    }>(
      db,
      sql`select m.role as org_role, mr.role as pulse_role, mr.sees_money, s.default_member_role
            from core.member m
            left join pulse.member_roles mr on mr.org_id = m.organization_id and mr.user_id = m.user_id
            left join pulse.settings s on s.org_id = m.organization_id
           where m.organization_id = ${who.orgId}::uuid and m.user_id = ${who.userId}::uuid
           limit 1`,
    );
    if (!row) return NO_ACCESS;
    const orgRole = parseOrgRole(row.org_role);
    if (!orgRole) return NO_ACCESS;
    const explicit = row.pulse_role ? { role: row.pulse_role, seesMoney: Boolean(row.sees_money) } : null;
    const access = resolveAccess({
      explicit,
      orgRole,
      defaultMemberRole: isPulseRole(row.default_member_role) ? row.default_member_role : 'none',
    });
    const { usesCoreRoles, resolveAppAssignments } = await import('@kitstak/db/member-roles');
    if (!usesCoreRoles('pulse')) return access;
    return projectPulseAccess(access, await resolveAppAssignments(db, { ...who, app: 'pulse' }, []));
  } catch {
    return NO_ACCESS;
  }
}

export function projectPulseAccess(access: PulseAccess, rows: readonly RoleAssignment[]): PulseAccess {
  const { assignments, role, seesMoney, seesWages } = pulseGrants(rows);
  return {
    ...access,
    role,
    canRead: holds({ assignments }, pulsePermission('pulse:read')),
    canLog: holds({ assignments }, pulsePermission('production:log')),
    canManageJobs: holds({ assignments }, pulsePermission('job:manage')),
    seesMoney,
    seesWages,
  };
}
