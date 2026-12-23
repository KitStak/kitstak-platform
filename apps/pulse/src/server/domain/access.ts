/**
 * Authoritative permission checks. Every domain read and write starts with `requirePulse`.
 *
 * `pulseAccessFor` is the single place that turns an actor into a Pulse role (SPEC section 3).
 * A person's role is the first of these that applies:
 *   1. their explicit row in `pulse.member_roles`,
 *   2. their org role (members get `settings.default_member_role`).
 * A role in another app never gives a Pulse role (T-08, PR-5): the warehouse user row step is gone,
 * closing #237. What a role may do comes from the central role templates (`@kitstak/permissions`)
 * through `src/lib/permissions.ts`, and `requirePulse` checks it with `authorize()`.
 * `resolveAccess` is the pure half, so sibling apps and tests share the exact rule.
 */
import 'server-only';
import { resolveAppAssignments, usesCoreRoles, type RoleAssignment } from '@kitstak/db/member-roles';
import { cache } from 'react';
import { sql } from 'drizzle-orm';
import { pulseGrants } from '@kitstak/pulse-bridge/permissions';
import { pulseAllows } from '@kitstak/pulse-bridge/authorize';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { forbidden } from '@/server/errors';
import {
  canSeeMoney,
  canSeeWages,
  isPulseRole,
  pulseRoleFromOrgRole,
  type OrgRole,
  type PulseAction,
  type PulseRole,
} from '@/lib/permissions';
import type { DomainContext } from './_shared';

export interface PulseAccess {
  readonly assignments?: readonly RoleAssignment[];
  readonly role: PulseRole;
  /** `money:read`: revenue, cost, profit and margin fields are filled in. */
  readonly seesMoney: boolean;
  /** `wage:read`: wage, tax and benefit detail of a labor rate. */
  readonly seesWages: boolean;
  /** Which step of the resolver decided the role (shown on People and roles). */
  readonly source: 'system' | 'explicit' | 'org';
  /** The per person "sees money" switch on the explicit row. */
  readonly seesMoneySwitch: boolean;
}

export const SYSTEM_ACCESS: PulseAccess = {
  role: 'owner',
  seesMoney: true,
  seesWages: true,
  source: 'system',
  seesMoneySwitch: true,
};

export interface AccessInputs {
  /** The person's `pulse.member_roles` row, when there is one. */
  readonly explicit: { readonly role: string; readonly seesMoney: boolean } | null;
  readonly orgRole: OrgRole | null;
  readonly defaultMemberRole: PulseRole;
}

/** The whole resolver as one pure function (SPEC section 3). */
export function resolveAccess(input: AccessInputs): PulseAccess {
  const explicitRole = input.explicit && isPulseRole(input.explicit.role) ? input.explicit.role : null;
  const seesMoneySwitch = Boolean(input.explicit?.seesMoney);
  const role = explicitRole ?? pulseRoleFromOrgRole(input.orgRole, input.defaultMemberRole);
  return {
    role,
    source: explicitRole ? 'explicit' : 'org',
    seesMoneySwitch,
    seesMoney: canSeeMoney(role, seesMoneySwitch),
    seesWages: canSeeWages(role),
  };
}

async function explicitRow(
  orgId: string,
  userId: string,
): Promise<{ explicit: AccessInputs['explicit']; defaultMemberRole: PulseRole }> {
  const result = await db.execute<{
    role: string | null;
    sees_money: boolean | null;
    default_member_role: string | null;
  }>(
    sql`select mr.role, mr.sees_money, s.default_member_role
          from (select 1) one
          left join pulse.member_roles mr on mr.org_id = ${orgId} and mr.user_id = ${userId}
          left join pulse.settings s on s.org_id = ${orgId}`,
  );
  const row = result.rows[0];
  const fallback = row?.default_member_role;
  return {
    explicit: row?.role ? { role: row.role, seesMoney: Boolean(row.sees_money) } : null,
    defaultMemberRole: isPulseRole(fallback) ? fallback : 'none',
  };
}

async function resolveNow(orgId: string, userId: string, orgRole: OrgRole): Promise<PulseAccess> {
  const { explicit, defaultMemberRole } = await explicitRow(orgId, userId);
  const access = resolveAccess({ explicit, orgRole, defaultMemberRole });
  if (!usesCoreRoles('pulse')) return access;
  const rows = await resolveAppAssignments(db, { orgId, userId, app: 'pulse' }, []);
  return projectPulseAccess(access, rows);
}

export function projectPulseAccess(access: PulseAccess, rows: readonly RoleAssignment[]): PulseAccess {
  return { ...access, ...pulseGrants(rows) };
}

const resolve = cache(resolveNow);

export const pulseAccessFor = scoped(async function pulseAccessFor(ctx: DomainContext): Promise<PulseAccess> {
  if (ctx.actorKind !== 'user') return SYSTEM_ACCESS;
  return resolve(ctx.orgId, ctx.userId, ctx.orgRole);
});

/** Same as `pulseAccessFor` with no per request memo (right after a role change). */
export const freshPulseAccess = scoped(async function freshPulseAccess(
  ctx: DomainContext,
): Promise<PulseAccess> {
  if (ctx.actorKind !== 'user') return SYSTEM_ACCESS;
  return resolveNow(ctx.orgId, ctx.userId, ctx.orgRole);
});

export function accessDenied(role: PulseRole): Error {
  return forbidden(
    role === 'none'
      ? 'You do not have access to KitStak Pulse yet. Ask an admin of your workspace to give you a role.'
      : 'Your Pulse role cannot do this. Ask an admin of your workspace if you need it.',
  );
}

/**
 * Whether this person may do `action`, asked of the central check with the access already resolved.
 * The server half of `canPulse`: a flag for the screen, a filter on rows and a second rule after
 * `requirePulse` all ask here, never a role name.
 */
export const mayPulse = scoped(function mayPulse(
  who: Pick<DomainContext, 'orgId' | 'userId'>,
  access: Pick<PulseAccess, 'role'> & Partial<Pick<PulseAccess, 'seesMoneySwitch' | 'assignments'>>,
  action: PulseAction,
): boolean {
  return pulseAllows(who, access.role, Boolean(access.seesMoneySwitch), action, access.assignments);
});

/** Throws FORBIDDEN unless the actor may perform `action`. Returns the resolved access. */
export const requirePulse = scoped(async function requirePulse(
  ctx: DomainContext,
  action: PulseAction,
): Promise<PulseAccess> {
  const access = await pulseAccessFor(ctx);
  // The central check (T-08): deny by default, through `authorize()` in @kitstak/permissions.
  if (!mayPulse(ctx, access, action)) throw accessDenied(access.role);
  return access;
});

/** Throws FORBIDDEN unless the actor may read money (rate endpoints, money reports). */
export const requireMoney = scoped(async function requireMoney(ctx: DomainContext): Promise<PulseAccess> {
  const access = await requirePulse(ctx, 'pulse:read');
  if (!access.seesMoney)
    throw forbidden('Your Pulse role does not include money. Ask an admin of your workspace if you need it.');
  return access;
});
