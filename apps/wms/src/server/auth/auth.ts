import { siblingHandoffOrigin } from '@kitstak/auth/vercel-preview';
import { restrictedWarehouse } from '../db/restricted';
/**
 * WMS runtime Better Auth instance (blueprint §1.4) — the shared `@kitstak/auth`
 * factory bound to the WMS database. Cookie names (`kitstak.*`), session TTLs, the
 * organization plugin, rate-limit rules, the bcrypt password-compat hasher and the
 * password-policy/lockout plugin are package behaviour shared with CRM (auth review
 * 2026-11-11 H1/M1: those invariants live in the factory, not per instance), so SSO
 * behaves identically on every origin. WMS adds:
 *
 *  - `disableSignUp` (auth review C1): WMS has no self-registration — users are
 *    provisioned by admins; `POST /api/auth/sign-up/email` answers 4xx here.
 *  - the policy loader (wms.company_settings.password_policy) and the audit sink
 *    writing wms.audit_log rows, injected into the factory's policy plugin.
 *  - `wmsSignInGate`: inactive-user refusal, SSO enforce / break-glass, and a block on
 *    Better Auth's own /change-password + /update-user (auth review M3) — password
 *    changes must go through the guarded /api/account/password route (Postgres rate
 *    limit, audit, wms mirrors, lockout clear).
 *
 * The database handle is async (postgres-js in production, PGlite locally), so the
 * instance is built lazily per database: `await getWmsAuth()`. Unit tests that mock
 * `@/server/api/db` therefore get an instance bound to their test database.
 * `nextCookies()` stays the LAST plugin (inside the shared factory).
 *
 * Stays local (T-13): the other product apps bind `createAppAuth` from
 * `@kitstak/billing/app-auth`. This one cannot, because the instance is built per database
 * handle behind an async getter, and it adds the sign in gate, the password policy loader,
 * the audit sink, `protectSessionReads` and its own secret and preview origin rules.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import {
  burnDummyPasswordVerify,
  createAuth,
  ipAddressFromTrustProxy,
  type KitstakAuth,
  withVercelPreviewOrigins,
} from '@kitstak/auth';
import {
  billingOrganizationOptions,
  inviteDoor,
  type BillingDb,
  type InviteDoor,
} from '@kitstak/billing/server';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import {
  account,
  invitation,
  member,
  organization,
  passwordPolicyState,
  rateLimit,
  session,
  team,
  teamMember,
  user,
  userProfiles,
  verification,
} from '@kitstak/db/schema';
import { usesCoreRoles } from '@kitstak/db/member-roles';
import { WMS_PLATFORM_SCHEMA } from '@kitstak/db/wms-tenants';
import { getPlatformDb, getTenantDbFor, type AppDb } from '@/server/api/db';
import { entitlementsAllowAll } from '@/server/auth/entitlements';
import { users } from '@/server/db/schema';
import { log } from '@/server/log';
import { writeAudit } from './audit';
import { auditSignInFailure, type PasswordPolicyAuditEvent } from '@kitstak/auth/password-policy';
import { getPasswordPolicy } from './password-policy';
import { buildAppOriginOptions, resolveAppOrigin } from '@kitstak/ui/app-urls';

const MIN_SECRET_LENGTH = 32;
let warnedMissingSecret = false;

/** Drizzle schema objects the Better Auth adapter needs (shared `core` tables). */
export const wmsAuthSchema = {
  user,
  session,
  account,
  verification,
  organization,
  member,
  team,
  teamMember,
  invitation,
  passwordPolicyState,
  // The drizzle adapter resolves plugin models by their mapped model name.
  password_policy_state: passwordPolicyState,
  // Better Auth database rate-limit storage (auth review M4) — model `rateLimit`.
  rateLimit,
};

let devSecret: string | null = null;

/**
 * Dev-only fallback secret (auth review 2026-11-11, M2): a per-install RANDOM secret
 * persisted to the gitignored `.data/` directory, never a repo-constant digest that is
 * identical across installs (and would let anyone forge the signed cookie-cache payload
 * on previews/LAN-exposed dev servers). If `.data` is unwritable, the secret is held in
 * memory for this process only.
 */
function devFallbackSecret(): string {
  if (devSecret) return devSecret;
  const dir = path.join(process.cwd(), '.data');
  const file = path.join(dir, 'better-auth-dev-secret');
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing.length >= MIN_SECRET_LENGTH) {
      devSecret = existing;
      return devSecret;
    }
  } catch {
    // first run (or unreadable) — generate below
  }
  const generated = randomBytes(48).toString('base64url');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, generated, { mode: 0o600 });
  } catch {
    // unwritable filesystem: per-process secret only (sessions reset on restart)
  }
  devSecret = generated;
  return devSecret;
}

/** BETTER_AUTH_SECRET (min 32 chars). Refuses to start in production when missing/short. */
export function betterAuthSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.BETTER_AUTH_SECRET;
  if (secret && secret.length >= MIN_SECRET_LENGTH) return secret;
  if (env.NODE_ENV === 'production') {
    throw new Error('BETTER_AUTH_SECRET is not configured (min 32 chars). Set it in the environment.');
  }
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    log.warn('BETTER_AUTH_SECRET missing — using a per-install random dev secret (.data)', {
      component: 'auth',
    });
  }
  return devFallbackSecret();
}

/**
 * The sign in settings from the environment. On a Vercel preview they are the preview's own
 * address, its hosts trusted and no cookie domain (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md).
 */
export function authEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return withVercelPreviewOrigins(env);
}

function baseURL(env: NodeJS.ProcessEnv = process.env): string {
  return authEnv(env).BETTER_AUTH_URL?.trim() || 'http://localhost:3000';
}

/** TRUSTED_ORIGINS (comma list of portal + CRM + WMS origins) plus this app's own origin. */
export function trustedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const source = authEnv(env);
  const fromEnv = (source.TRUSTED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return [...new Set([baseURL(source).replace(/\/+$/, ''), ...fromEnv])];
}

function normalizeEmail(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value.trim().toLowerCase() : null;
}

/**
 * Better Auth endpoints the WMS instance refuses (auth review M3): the catch-all would
 * otherwise serve /change-password with only in-memory limiting, no lockout coverage and
 * none of the WMS mirrors/audit. /update-user is blocked alongside (email-adjacent
 * fields are managed by the admin module).
 */
const BLOCKED_BETTER_AUTH_PATHS = new Set(['/change-password', '/update-user']);

export const USE_ACCOUNT_ENDPOINT_MESSAGE =
  'This endpoint is disabled. Change your password at /api/account/password.';

// The login policy and legacy auth audit are stored in the original warehouse.
// Even this bootstrap path must resolve its registered warehouse on a restricted pool.
async function authWarehouse(platform: AppDb) {
  return restrictedWarehouse() ? getTenantDbFor(WMS_PLATFORM_SCHEMA) : platform;
}

/** Core-only users do not have a local audit_log.user_id foreign key. */
async function auditUserId(db: AppDb, id: string): Promise<string | null> {
  const [local] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1);
  return local?.id ?? null;
}

/** An explicit session selection wins. Without one, only a single openable
 * warehouse can receive the event. Empty memberships do not affect attribution. */
async function recordPlatformLogin(db: AppDb, event: PasswordPolicyAuditEvent) {
  if (!event.userId) return;
  const { listWmsOrgs, openableOrgs } = await import('@/server/tenancy/registry');
  const warehouses = openableOrgs(await listWmsOrgs(db, event.userId));
  const selected = event.activeOrganizationId;
  const target =
    selected != null
      ? warehouses.find((choice) => choice.orgId === selected)
      : warehouses.length === 1
        ? warehouses[0]
        : undefined;
  if (target?.schemaName !== WMS_PLATFORM_SCHEMA) return;
  const warehouse = await authWarehouse(db);
  const localId = await auditUserId(warehouse, event.userId);
  await writeAudit(warehouse, {
    action: event.action,
    entity: 'user',
    entityId: event.userId,
    // Legacy reports group by the local subject (even for failures). Never put
    // a Core-only UUID in this foreign key, or a submitted address in entityId.
    userId: localId,
    outcome: event.outcome,
    detail: { email: event.email, ...(event.reason ? { reason: event.reason } : {}) },
    ip: event.ip,
    userAgent: event.userAgent,
  });
  if (event.action === 'auth.login' && event.outcome === 'success' && localId) {
    const now = new Date();
    await warehouse.update(userProfiles).set({ lastLoginAt: now }).where(eq(userProfiles.userId, localId));
    await warehouse.update(users).set({ lastLoginAt: now.toISOString() }).where(eq(users.id, localId));
  }
}

/** A WMS password session can switch organizations. Evaluate the shared identity
 * by ID against each openable warehouse before issuing it. An admin exception
 * for one tenant never exempts another. Other apps own their login hooks. */
async function passwordRefusal(db: AppDb, email: string) {
  if (!usesCoreRoles('wms')) {
    const warehouse = await authWarehouse(db);
    const [legacy] = await warehouse
      .select({ id: users.id, isActive: users.isActive })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (!legacy) return null;
    if (!legacy.isActive) return { id: legacy.id, reason: 'user_inactive' };
    const { passwordLoginBlockedBySso } = await import('@/server/repositories/apps-sso');
    return (await passwordLoginBlockedBySso(warehouse, legacy.id))
      ? { id: legacy.id, reason: 'sso_required' }
      : null;
  }

  const [identity] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);
  if (!identity) return null;
  const { id } = identity;
  const { listWmsOrgs, openableOrgs } = await import('@/server/tenancy/registry');
  const { loadWarehouseAccess } = await import('./session-store');
  const { passwordLoginBlockedBySso } = await import('@/server/repositories/apps-sso');
  let active = false;
  let inactive = false;
  for (const org of openableOrgs(await listWmsOrgs(db, id))) {
    if (!org.schemaName) continue;
    const tenant =
      org.schemaName === WMS_PLATFORM_SCHEMA && !restrictedWarehouse()
        ? db
        : await getTenantDbFor(org.schemaName);
    const access = await loadWarehouseAccess(db, org.schemaName, id, async () => tenant);
    if (!access.ok) {
      if (access.reason === 'user_inactive') inactive = true;
      continue;
    }
    active = true;
    if (await passwordLoginBlockedBySso(tenant, id)) return { id, reason: 'sso_required' };
  }
  return inactive && !active ? { id, reason: 'user_inactive' } : null;
}

/**
 * before hook (WMS-local policy, kept out of the shared package):
 *  - /change-password and /update-user are 403 (see BLOCKED_BETTER_AUTH_PATHS);
 *  - inactive WMS users cannot sign in;
 *  - SSO enforce: non-admin password sign-in is refused while SSO is active + enforced
 *    (admin break-glass stays open).
 * Both sign-in refusals answer with the GENERIC invalid-credentials error (auth review
 * M5 — a distinct message/code is an account-state oracle); the specific reason goes to
 * wms.audit_log only.
 */
function wmsSignInGate(db: AppDb) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path && BLOCKED_BETTER_AUTH_PATHS.has(ctx.path)) {
      throw new APIError('FORBIDDEN', {
        message: USE_ACCOUNT_ENDPOINT_MESSAGE,
        code: 'USE_ACCOUNT_ENDPOINT',
      });
    }
    if (ctx.path !== '/sign-in/email') return;
    const email = normalizeEmail((ctx.body as { email?: unknown } | undefined)?.email);
    if (!email) return;
    const refused = await passwordRefusal(db, email);
    if (!refused) return;
    const genericRejection = async (reason: string): Promise<APIError> => {
      await auditSignInFailure(db, refused.id);
      try {
        await recordPlatformLogin(db, {
          action: 'auth.login',
          outcome: 'failure',
          userId: refused.id,
          email,
          ip: ctx.headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
          userAgent: ctx.headers?.get('user-agent') ?? null,
          reason,
        });
      } catch {
        // A missing audit store cannot change the uniform refusal.
      }
      return new APIError('UNAUTHORIZED', {
        message: 'Invalid email or password',
        code: 'INVALID_EMAIL_OR_PASSWORD',
      });
    };
    const password = (ctx.body as { password?: unknown } | undefined)?.password;
    // Match the wrong-password verifier's cost even when the before hook rejects.
    await burnDummyPasswordVerify(password);
    throw await genericRejection(refused.reason);
  });
}

/** The shared billing rules and invite mailer, bound to this database. */
function billingOrganizationInput(db: AppDb): Parameters<typeof billingOrganizationOptions>[0] {
  return {
    db: db as unknown as BillingDb,
    portalUrl: siblingHandoffOrigin(
      'wms',
      'portal',
      resolveAppOrigin('portal', process.env.NEXT_PUBLIC_PORTAL_URL, buildAppOriginOptions()),
      process.env,
    ),
    allowAll: entitlementsAllowAll,
    // Lets the invite link prove the mailbox, so an invited person is not asked for a code.
    inviteSecret: betterAuthSecret(),
  };
}

/**
 * The shared invite sender (the same email and link as the Portal and the CRM), for an invite
 * WMS issues again itself: Resend invite in the Add user refusal (F-46).
 */
export function orgInviteDoor(db: AppDb): InviteDoor {
  return inviteDoor(billingOrganizationInput(db));
}

function buildAuth(db: AppDb): KitstakAuth {
  const ipAddress = ipAddressFromTrustProxy(process.env.TRUST_PROXY);
  return createAuth({
    auditSource: 'wms',
    protectSessionReads: true,
    db,
    schema: wmsAuthSchema,
    secret: betterAuthSecret(),
    baseURL: baseURL(),
    trustedOrigins: trustedOrigins(),
    useSecureCookies: process.env.NODE_ENV === 'production',
    ...(authEnv().AUTH_COOKIE_DOMAIN ? { cookieDomain: authEnv().AUTH_COOKIE_DOMAIN } : {}),
    // Auth review C1: no self-registration on WMS — admins provision every user.
    disableSignUp: true,
    // NEW-3: Better Auth's rate-limit/session IP resolution mirrors the clientIp()
    // trust decision (TRUST_PROXY env); see ipAddressFromTrustProxy for the contract.
    ...(ipAddress ? { ipAddress } : {}),
    hooks: { before: wmsSignInGate(db) },
    // Billing rules for the shared organization endpoints (docs/billing/CONTRACTS.md section
    // 15.2): the seat limit on invites and joins, and no deleting an org with a running plan.
    // The platform handle serves the `core` tables these read.
    organization: billingOrganizationOptions(billingOrganizationInput(db)),
    passwordPolicy: {
      loadPolicy: async () => await getPasswordPolicy(await authWarehouse(db)),
      // The shared plugin awaits this hook inside its best-effort audit boundary.
      onAuditEvent: (event) => recordPlatformLogin(db, event),
    },
  });
}

export type WmsAuth = KitstakAuth;

/** One instance per database handle (tests swap databases; production has one). */
const instances = new WeakMap<object, WmsAuth>();

export async function getWmsAuth(): Promise<WmsAuth> {
  // Better Auth reads shared identity tables on the platform handle. The Core
  // password gate checks each applicable tenant before creating a session.
  const db = await getPlatformDb();
  let auth = instances.get(db as object);
  if (!auth) {
    auth = buildAuth(db);
    instances.set(db as object, auth);
  }
  return auth;
}
