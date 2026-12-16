/**
 * A person's Crew role (docs/crew/SPEC.md section 3.1), the first of these that applies:
 *   1. their row in `crew.member_roles` (set by an admin or by the claim step);
 *   2. their org role: owner gives owner, admin gives admin, member gives
 *      `crew.settings.default_member_role` (default none), viewer and guest give none.
 * Being linked to a Crew person never grants a role by itself.
 *
 * `resolveRole` is the pure half, so the Crew app, sibling apps and tests share the exact rule.
 */
import {
  holds,
  fieldDenies,
  coveringAssignments,
  isSuspendedMembership,
} from '@kitstak/permissions/effective';
import type { RoleAssignment } from '@kitstak/permissions/types';
import { sql } from 'drizzle-orm';
import { crewAssignments, crewPermission } from './permissions';
import { crewAvailability, isUuid, queryOne, type BridgeExecutor } from './executor';
import {
  CREW_ROLES,
  DEFAULT_MEMBER_ROLES,
  NO_CREW_ACCESS,
  type CrewAccess,
  type CrewReader,
  type CrewRole,
  type DefaultMemberRole,
  type OrgRole,
} from './types';

const RANK: Readonly<Record<CrewRole, number>> = {
  owner: 6,
  admin: 5,
  payroll: 4,
  supervisor: 3,
  lead: 2,
  viewer: 1,
  none: 0,
};
const ORG_RANK: Readonly<Record<OrgRole, number>> = {
  owner: 6,
  admin: 5,
  member: 4,
  warehouse: 3,
  viewer: 2,
  guest: 1,
};

export function isCrewRole(value: unknown): value is CrewRole {
  return typeof value === 'string' && (CREW_ROLES as readonly string[]).includes(value);
}

export function isDefaultMemberRole(value: unknown): value is DefaultMemberRole {
  return typeof value === 'string' && (DEFAULT_MEMBER_ROLES as readonly string[]).includes(value);
}

/** True when `role` is at least `min` (owner > admin > payroll > supervisor > lead > viewer > none). */
export function crewRoleAtLeast(role: CrewRole | null | undefined, min: CrewRole): boolean {
  if (!role) return false;
  return RANK[role] >= RANK[min];
}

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
 * Step 2 alone: the org role. A warehouse only person is the floor staff Crew is for, so they get
 * the same default as a plain member (`crew.settings.default_member_role`). An explicit Crew role
 * (step 1) still wins, for them as for anyone.
 */
export function crewRoleFromOrgRole(
  orgRole: OrgRole | null | undefined,
  defaultMemberRole: DefaultMemberRole = 'none',
): CrewRole {
  if (orgRole === 'owner') return 'owner';
  if (orgRole === 'admin') return 'admin';
  if (orgRole === 'member' || orgRole === 'warehouse') return defaultMemberRole;
  return 'none';
}

/** Pay type, wages and payroll exports: owner, admin and payroll (SPEC 3.2). */
export const canSeePay = (role: CrewRole): boolean => crewRoleAtLeast(role, 'payroll');
/** Emergency contact, home address and phone: supervisor and up (SPEC 3.2). */
export const canSeePrivate = (role: CrewRole): boolean => crewRoleAtLeast(role, 'supervisor');
/**
 * Approving site weeks (`hours:approve`, SPEC 3.3): supervisor and up. The Crew app's action table
 * (apps/crew/src/lib/permissions.ts) gives the same answer; a Crew test checks the two agree.
 */
export const canApproveHours = (role: CrewRole): boolean => crewRoleAtLeast(role, 'supervisor');

/**
 * Every explicit site list is binding, including for leads who also need the crew relationship. Crew's own site lists (approvals,
 * attendance, labor rules) filter with this.
 */
export function seesSite(access: Pick<CrewAccess, 'role' | 'siteIds'>, siteId: string): boolean {
  const sites = siteLimit(access);
  return sites === null || sites.includes(siteId);
}

/** The sites a grant is tied to, or null when the access is not limited by site. */
function siteLimit(access: Pick<CrewAccess, 'role' | 'siteIds'>): readonly string[] | null {
  return access.siteIds;
}

/**
 * Whether this access sees every site of the org (SPEC 3.2): any role but none, except a lead
 * (their own crew only) and a supervisor tied to sites (those sites only, `seesSite`). Org wide
 * numbers (the Portal Crew tile) are for these people only.
 */
export function seesEverySite(access: Pick<CrewAccess, 'role' | 'siteIds'>): boolean {
  if (access.role === 'none' || access.role === 'lead') return false;
  return siteLimit(access) === null;
}

export interface RoleInputs {
  /** The person's `crew.member_roles` row, when there is one. */
  readonly explicit: { readonly role: string; readonly siteIds: readonly string[] | null } | null;
  readonly orgRole: OrgRole | null;
  readonly defaultMemberRole: string | null | undefined;
  readonly linkedPersonId?: string | null;
}

/** The whole resolver as one pure function. A person who is not in the org (no org role) gets none. */
export function resolveRole(input: RoleInputs): CrewAccess {
  if (!input.orgRole) return NO_CREW_ACCESS;
  const fallback = isDefaultMemberRole(input.defaultMemberRole) ? input.defaultMemberRole : 'none';
  const explicitRole = input.explicit && isCrewRole(input.explicit.role) ? input.explicit.role : null;
  const role = explicitRole ?? crewRoleFromOrgRole(input.orgRole, fallback);
  const scoped = role === 'supervisor' || role === 'lead';
  const siteIds = scoped && explicitRole && input.explicit?.siteIds ? [...input.explicit.siteIds] : null;
  return {
    role,
    siteIds,
    canSeePay: canSeePay(role),
    canSeePrivate: canSeePrivate(role),
    source: explicitRole ? 'explicit' : 'org',
    linkedPersonId: input.linkedPersonId ?? null,
  };
}

/**
 * The reader's Crew access, read from the shared database. Never throws: no Crew schema, a
 * person who is not a member, a bad id or any error answer `NO_CREW_ACCESS` (role none).
 */
export async function resolveCrewAccess(db: BridgeExecutor, who: CrewReader): Promise<CrewAccess> {
  if (!isUuid(who.orgId) || !isUuid(who.userId)) return NO_CREW_ACCESS;
  try {
    if (!(await crewAvailability(db)).installed) return NO_CREW_ACCESS;
    const row = await queryOne<{
      org_role: string | null;
      crew_role: string | null;
      site_ids: string[] | null;
      default_member_role: string | null;
      person_id: string | null;
    }>(
      db,
      sql`select m.role as org_role, mr.role as crew_role, mr.site_ids, s.default_member_role, p.id as person_id
            from (select 1) one
            left join core.member m on m.organization_id = ${who.orgId} and m.user_id = ${who.userId}
            left join crew.member_roles mr on mr.org_id = ${who.orgId} and mr.user_id = ${who.userId}
            left join crew.settings s on s.org_id = ${who.orgId}
            left join crew.people p on p.org_id = ${who.orgId} and p.user_id = ${who.userId} and p.deleted_at is null and p.status <> 'ended'
           limit 1`,
    );
    if (!row) return NO_CREW_ACCESS;
    const access = resolveRole({
      explicit: row.crew_role ? { role: row.crew_role, siteIds: row.site_ids } : null,
      orgRole: parseOrgRole(row.org_role),
      defaultMemberRole: row.default_member_role,
      linkedPersonId: row.person_id,
    });
    const { usesCoreRoles, resolveAppAssignments } = await import('@kitstak/db/member-roles');
    if (!usesCoreRoles('crew')) return access;
    return projectCrewAccess(access, await resolveAppAssignments(db, { ...who, app: 'crew' }, []));
  } catch {
    return NO_CREW_ACCESS;
  }
}

// These actions change organization-wide data and have no site-specific target.
const orgOnly = new Set([
  'crew.settings.manage',
  'crew.roles.manage',
  'crew.sample_data.manage',
  'crew.data.purge',
  'crew.cert_types.manage',
  'crew.kiosks.manage',
  'crew.labor_rules.manage',
  'crew.time_off.manage_balances',
]);

export function projectCrewAccess(access: CrewAccess, rows: readonly RoleAssignment[]): CrewAccess {
  const siteGrants = rows
    .filter((g) => g.app === 'crew' && g.role !== 'crew.linked_person')
    .map((g) => ({
      ...g,
      permissions: g.permissions.filter(
        (p) => !p.startsWith('crew.self.') && (g.scopes?.site === 'all' || !orgOnly.has(p)),
      ),
    }));
  return projectRange({ ...access, siteGrants }, siteGrants, 'crew.workspace.read');
}

/** Each operation uses the union of its own grants. Other permissions must cover that whole range. */
export function crewForAction(access: CrewAccess, action: string): CrewAccess {
  if (!access.siteGrants || action.startsWith('self:')) return access;
  return projectRange(access, access.siteGrants, crewPermission(action));
}

/** Narrow a previously authorized range before reading fields or controls on one row. */
export function crewAtSite(access: CrewAccess, siteId: string): CrewAccess {
  if (!seesSite(access, siteId)) return { ...NO_CREW_ACCESS, siteIds: [], assignments: [] };
  if (!access.siteGrants) return access;
  return projectRange(access, access.siteGrants, 'crew.workspace.read', siteId);
}

function projectRange(
  access: CrewAccess,
  grants: readonly RoleAssignment[],
  permission: string,
  siteId?: string,
): CrewAccess {
  const usable = grants.filter(
    (g) =>
      g.permissions.length &&
      Object.entries(g.scopes ?? {}).every(([kind, scope]) => kind === 'site' || scope === 'all') &&
      (g.scopes?.site === 'all' || (Array.isArray(g.scopes?.site) && g.scopes.site.length)),
  );
  const matching = usable.filter((g) => g.permissions.includes(permission));
  // An action-only template still needs a safe default range even without workspace access.
  const range =
    matching.length || permission !== 'crew.workspace.read'
      ? matching
      : usable.filter((g) => !g.role.startsWith('custom:'));
  const site = siteId
    ? [siteId]
    : !range.length || range.some((g) => g.scopes?.site === 'all')
      ? 'all'
      : [...new Set(range.flatMap((g) => (Array.isArray(g.scopes?.site) ? g.scopes.site : [])))];
  const assignments = coveringAssignments(grants, { site });
  const active = siteId
    ? usable.filter((g) => g.scopes?.site === 'all' || g.scopes?.site?.includes(siteId))
    : range;
  // A lead relationship limits only sites lacking an independent grant for this action.
  const independent = active.filter((g) => g.role !== 'crew.lead' && g.permissions.includes(permission));
  const independentSites = [
    ...new Set(independent.flatMap((g) => (Array.isArray(g.scopes?.site) ? g.scopes.site : []))),
  ];
  const leadOnly =
    active.some((g) => g.role === 'crew.lead' && g.permissions.includes(permission)) &&
    !independent.some((g) => g.scopes?.site === 'all') &&
    (site === 'all' || site.some((id) => !independentSites.includes(id)));
  const role = leadOnly
    ? 'lead'
    : (CREW_ROLES.find((name) => name !== 'lead' && active.some((g) => g.role === 'crew.' + name)) ?? 'none');
  // Self-service is a live relationship, never a permanent permission from a migration.
  const self = crewAssignments({ role: 'none', siteIds: null, linkedPersonId: access.linkedPersonId });
  const authorized: RoleAssignment[] = [...assignments, ...self];
  const denies = fieldDenies({ assignments: authorized }, 'crew');
  return {
    ...access,
    role,
    independentSites: leadOnly ? independentSites : [],
    siteIds: site === 'all' ? null : [...site],
    assignments: authorized.map((grant) => ({
      ...grant,
      permissions: grant.permissions.filter((permission) => {
        if (
          denies.includes('crew.pay') &&
          ['crew.pay.read', 'crew.pay.manage', 'crew.payroll.export'].includes(permission)
        )
          return false;
        return !(denies.includes('crew.private') && permission === 'crew.people.read_private');
      }),
    })),
    canSeePay: holds({ assignments }, 'crew.pay.read') && !denies.includes('crew.pay'),
    canSeePrivate: holds({ assignments }, 'crew.people.read_private') && !denies.includes('crew.private'),
  };
}
