import { runAsActor } from '@kitstak/db/request-actor';
/**
 * Organization lookups for the launcher, billing and settings pages. Reads the shared
 * Better Auth tables in `core` directly through Drizzle (same posture as CRM's
 * `findOrgMembership`); writes go through the Better Auth organization endpoints.
 */
import { isSuspendedMembership } from '@/lib/org-permissions';
import 'server-only';
import { bindPortalOrg } from './tenant';
import { asc, eq } from 'drizzle-orm';
import { defaultOrgIdFor } from '@kitstak/auth/sign-in-block';
import type { RawSqlExecutor } from '@kitstak/auth/password-policy';
import { member, organization, user } from '@kitstak/db/schema';
import { db } from '@/server/db';
import type { Session } from '@/server/session';

export interface OrgSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  /** First role string of the caller's membership ('owner' | 'admin' | 'member' | ...). */
  readonly role: string;
  /**
   * The whole `core.member.role` string, a comma list ('warehouse,billing'). Read it for a rule that
   * depends on every role the person holds, such as `isWarehouseOnlyRole` in @kitstak/auth.
   */
  readonly roleString: string;
}

/** Every organization the user is an active member of, alphabetically. */
export async function listUserOrgs(userId: string): Promise<OrgSummary[]> {
  const rows = await runAsActor(
    userId,
    async () =>
      await db
        .select({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          logo: organization.logo,
          role: member.role,
        })
        .from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(eq(member.userId, userId))
        .orderBy(asc(organization.name)),
  );
  return rows
    .filter((row) => !isSuspendedMembership(row.role))
    .map((row) => ({ ...row, role: row.role.split(',')[0]?.trim() || 'member', roleString: row.role }));
}

export interface OrgOwner {
  readonly name: string;
  readonly email: string;
}

/**
 * The organization's owner (billing contact for the upgrade flow). Role strings can be
 * comma lists; deactivated members never match. Oldest owner membership wins so the
 * contact stays stable when ownership is later shared.
 */
export async function getOrgOwner(orgId: string): Promise<OrgOwner | null> {
  const rows = await db
    .select({ name: user.name, email: user.email, role: member.role, createdAt: member.createdAt })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.organizationId, orgId))
    .orderBy(asc(member.createdAt));
  const owner = rows.find(
    (row) => !isSuspendedMembership(row.role) && row.role.split(',').some((part) => part.trim() === 'owner'),
  );
  return owner ? { name: owner.name, email: owner.email } : null;
}

/**
 * The org the launcher should show: the session's active organization when the user is still a
 * member of it. Otherwise the one they worked in last, else one they own, else the one they joined
 * first (`defaultOrgIdFor` in @kitstak/auth, the same rule a new session starts with). null when
 * they are in none (no-org empty state).
 *
 * It was "otherwise the first by name" before (review round 4): an owner who is also a member of
 * an organization earlier in the alphabet landed there after every sign in, and the one button of
 * her failed payment email told her to ask someone else.
 */
export async function resolveActiveOrg(
  session: Session,
  orgs?: readonly OrgSummary[],
): Promise<OrgSummary | null> {
  const resolved = await pickActiveOrg(session, orgs);
  if (resolved) bindPortalOrg(resolved.id);
  return resolved;
}
async function pickActiveOrg(session: Session, orgs?: readonly OrgSummary[]): Promise<OrgSummary | null> {
  const memberships = orgs
    ? orgs.filter((org) => !isSuspendedMembership(org.roleString))
    : await listUserOrgs(session.user.id);
  if (memberships.length === 0) return null;
  const activeId = session.session.activeOrganizationId;
  const active = memberships.find((org) => org.id === activeId);
  if (active) return active;
  if (memberships.length === 1) return memberships[0] ?? null;
  let preferredId: string | null = null;
  try {
    preferredId = await defaultOrgIdFor(db as unknown as RawSqlExecutor, session.user.id);
  } catch (error: unknown) {
    console.error('[portal] could not read the starting organization', error);
  }
  return memberships.find((org) => org.id === preferredId) ?? memberships[0] ?? null;
}

export interface OrgMemberSummary {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  /** First role of the membership. */
  readonly role: string;
}

/** Active members of an org by name. Used by the billing team page to pick a billing manager. */
export async function listOrgMembers(orgId: string): Promise<OrgMemberSummary[]> {
  const rows = await db
    .select({ userId: user.id, name: user.name, email: user.email, role: member.role })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.organizationId, orgId))
    .orderBy(asc(user.name));
  return rows
    .filter((row) => !isSuspendedMembership(row.role))
    .map((row) => ({ ...row, role: row.role.split(',')[0]?.trim() || 'member' }));
}

/** True when the user is an active member of the org. The test gateway pages check this themselves. */
export async function isActiveOrgMember(userId: string, orgId: string): Promise<boolean> {
  const rows = await runAsActor(
    userId,
    async () =>
      await db
        .select({ role: member.role, userId: member.userId })
        .from(member)
        .where(eq(member.organizationId, orgId)),
  );
  return rows.some((row) => row.userId === userId && !isSuspendedMembership(row.role));
}
