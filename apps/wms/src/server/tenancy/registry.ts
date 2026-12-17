import { runAsActor, runAuthMember } from '@kitstak/db/request-actor';
import { restrictedWarehouse } from '../db/restricted';
/**
 * Organization ↔ WMS schema registry (core.wms_tenants) and per-user org choices.
 *
 * One separate warehouse per organization: a signed-in user works in exactly one org's WMS
 * at a time — the org picked by the `kitstak.wms_org` cookie (header org switcher), else the
 * Better Auth active organization, else the platform org, else their first org. Only orgs
 * the user is a MEMBER of, that hold the `wms` entitlement and whose warehouse is provisioned
 * are selectable; an entitled org without a warehouse is offered for setup to its owners/admins.
 */
import { isSuspendedMember } from '@/server/auth/member-status';
import { asc, eq, sql } from 'drizzle-orm';
import { member, organization, wmsTenants } from '@kitstak/db/schema';
import { assertWmsSchemaName, isWmsSchemaName, WMS_PLATFORM_SCHEMA } from '@kitstak/db/wms-tenants';
import { isWmsSetupRole, maySetUpWmsWarehouse } from '@kitstak/db/wms-access';
import type { AppDb } from '@/server/api/db';
import { wmsAccessForOrg } from '@/server/auth/entitlements';
import { dbGet } from '@/server/db/sql';
import { currentWmsSchema } from '@/server/db/tenant';

/** Cookie holding the org id the user last picked in the WMS org switcher. */
export const WMS_ORG_COOKIE = 'kitstak.wms_org';

/** The platform org (mirrors PLATFORM_ORG_SLUG in auth/credentials; no import cycle). */
const PLATFORM_ORG_SLUG = 'kitstak';

export interface WmsOrgChoice {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  /** The user's core.member role(s), comma-separated as Better Auth stores them. */
  readonly memberRole: string;
  /** Active warehouse schema, or null when the org has no warehouse yet. */
  readonly schemaName: string | null;
  /** WMS is in the org's plan: full access or view only. False = not in the plan (locked). */
  readonly entitled: boolean;
  /**
   * True while the org's plan is view only (trial over, payment late, paused, plan ended): the
   * warehouse opens and reads, every change is refused. Omitted means false.
   */
  readonly viewOnly?: boolean;
}

/** Org roles allowed to set up an org's warehouse: the shared rule (`@kitstak/db/wms-access`). */
export const isSetupRole = isWmsSetupRole;

/** Every org the user belongs to, with its warehouse schema and WMS entitlement. */
export async function listWmsOrgs(platformDb: AppDb, userId: string): Promise<WmsOrgChoice[]> {
  const rows = await runAsActor(
    userId,
    async () =>
      await platformDb
        .select({
          orgId: organization.id,
          name: organization.name,
          slug: organization.slug,
          memberRole: member.role,
          schemaName: wmsTenants.schemaName,
          status: wmsTenants.status,
        })
        .from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .leftJoin(wmsTenants, eq(wmsTenants.orgId, organization.id))
        .where(eq(member.userId, userId))
        .orderBy(asc(member.createdAt)),
  );
  const choices: WmsOrgChoice[] = [];
  for (const r of rows) {
    // A switched off member (CRM "Deactivate", role `deactivated:<role>`) has no seat here.
    if (isSuspendedMember(r.memberRole)) continue;
    // The platform org owns `wms` even before its registry row exists (fresh dev/test DBs).
    const registered =
      r.status === 'active' && r.schemaName && isWmsSchemaName(r.schemaName) ? r.schemaName : null;
    const schemaName = registered ?? (r.slug === PLATFORM_ORG_SLUG && !r.status ? WMS_PLATFORM_SCHEMA : null);
    const planDb =
      schemaName && restrictedWarehouse()
        ? await (await import('../api/db')).getTenantDbFor(schemaName)
        : platformDb;
    // An unprovisioned workspace has no warehouse handle. Scope the Core
    // read only to the active membership returned by the actor lookup above.
    const access = await runAuthMember(userId, r.orgId, () => wmsAccessForOrg(planDb, r.orgId));
    choices.push({
      orgId: r.orgId,
      name: r.name,
      slug: r.slug,
      memberRole: r.memberRole,
      schemaName,
      entitled: access !== 'locked',
      // Only set when true, so callers that compare choices exactly keep working.
      ...(access === 'read_only' ? { viewOnly: true } : {}),
    });
  }
  return choices;
}

/** Orgs whose warehouse the user can open right now. */
export const openableOrgs = (choices: readonly WmsOrgChoice[]): WmsOrgChoice[] =>
  choices.filter((c) => c.entitled && c.schemaName !== null);

/**
 * The orgs a request may open. The session's active org (picked in the Portal or any app's
 * switcher) is authoritative: when the user is a member of it, only that org is in play, so the
 * WMS never quietly opens another org's warehouse. With no active org (or one they left), all.
 */
export function scopeToActiveOrg(
  choices: readonly WmsOrgChoice[],
  activeOrgId: string | null | undefined,
): WmsOrgChoice[] {
  const active = activeOrgId ? choices.find((c) => c.orgId === activeOrgId) : undefined;
  return active ? [active] : [...choices];
}

/**
 * Orgs in the order a request should try them: active org, then cookie pick, then the
 * platform org, then membership order — openable orgs first, then provisioned but
 * unentitled ones (the entitlement gate then shows the locked page, not "no warehouse").
 * Session resolution walks this list until the user has an active profile in one.
 */
export function rankWmsOrgs(
  choices: readonly WmsOrgChoice[],
  prefs: { readonly cookieOrgId?: string | null; readonly activeOrgId?: string | null },
): WmsOrgChoice[] {
  const rank = (pool: readonly WmsOrgChoice[]): WmsOrgChoice[] => {
    const score = (c: WmsOrgChoice): number =>
      c.orgId === prefs.activeOrgId
        ? 0
        : c.orgId === prefs.cookieOrgId
          ? 1
          : c.schemaName === WMS_PLATFORM_SCHEMA
            ? 2
            : 3;
    return [...pool].sort((a, b) => score(a) - score(b)); // stable: membership order within a tier
  };
  const open = openableOrgs(choices);
  const locked = choices.filter((c) => c.schemaName !== null && !open.includes(c));
  return [...rank(open), ...rank(locked)];
}

/** The first org `rankWmsOrgs` would try, or null. */
export function pickWmsOrg(
  choices: readonly WmsOrgChoice[],
  prefs: { readonly cookieOrgId?: string | null; readonly activeOrgId?: string | null },
): WmsOrgChoice | null {
  return rankWmsOrgs(choices, prefs)[0] ?? null;
}

/**
 * Entitled orgs without a warehouse that this user may set up (org owner/admin). Setting up a
 * warehouse is a change, so a view only org is not offered one. The rule is shared with the
 * Portal's WMS tile (`maySetUpWmsWarehouse` in `@kitstak/db/wms-access`).
 */
export const setupCandidates = (choices: readonly WmsOrgChoice[]): WmsOrgChoice[] =>
  choices.filter(maySetUpWmsWarehouse);

/** True when a `core.member.role` string is the billing only role and nothing else. */
export function isBillingOnlyMemberRole(memberRole: string | null): boolean {
  const parts = (memberRole ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => part === 'billing');
}

/**
 * The organization a person only manages billing for, or null. Such a person has no seat and no
 * warehouse profile, so no warehouse opens for them: the lock screen says so, with a way back to
 * Billing. It answers when every organization of theirs is billing only, or when the one they
 * last worked in (`preferred`: the switcher cookie, then the active organization) is.
 */
export function billingOnlyOrg(
  choices: readonly WmsOrgChoice[],
  preferred: readonly (string | null)[],
): WmsOrgChoice | null {
  const billing = choices.filter((choice) => isBillingOnlyMemberRole(choice.memberRole));
  if (billing.length === 0) return null;
  const asked = billing.find((choice) => preferred.includes(choice.orgId));
  if (asked) return asked;
  return billing.length === choices.length ? (billing[0] ?? null) : null;
}

/** Records the platform org as the owner of the original `wms` schema (idempotent). */
export async function registerPlatformTenant(db: AppDb, orgId: string): Promise<void> {
  await db
    .insert(wmsTenants)
    .values({ orgId, schemaName: WMS_PLATFORM_SCHEMA, status: 'active', provisionedAt: new Date() })
    .onConflictDoNothing();
}

/**
 * The organization that owns a handle's warehouse: the registry row for its schema (any
 * status — provisioning seeds run before activation). Null when the schema is not registered
 * (the platform schema before its org exists).
 */
export async function orgIdForDb(db: AppDb): Promise<string | null> {
  const schemaName = assertWmsSchemaName(await currentWmsSchema(db));
  const exists = await dbGet<{ ok: boolean }>(
    db,
    sql`SELECT to_regclass('core.wms_tenants') IS NOT NULL AS ok`,
  );
  if (!exists?.ok) return null;
  const row = (
    await db
      .select({ orgId: wmsTenants.orgId })
      .from(wmsTenants)
      .where(eq(wmsTenants.schemaName, schemaName))
      .limit(1)
  )[0];
  return row?.orgId ?? null;
}
