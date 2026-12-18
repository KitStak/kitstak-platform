/**
 * Runtime Better Auth instance for KitStak Pulse: thin wrapper over the shared
 * `@kitstak/auth` factory (BLUEPRINT.md §1.1/§6). Cookie names, session TTLs,
 * rate-limit rules and the organization plugin are package behaviour shared with
 * CRM and WMS, so the session cookie minted here works on every origin.
 *
 * Sign-up stays on the portal (the front door): this app sets disableSignUp.
 * Server-only. Route handler: `src/app/api/auth/[...all]/route.ts`.
 */
import 'server-only';
import { createAuth, ipAddressFromTrustProxy, type KitstakAuth } from '@kitstak/auth';
import { billingOrganizationOptions } from '@kitstak/billing/server';
import * as schema from '@kitstak/db/schema';
import { systemDb } from '@/server/db/system';
import { entitlementsAllowAll } from '@/server/entitlements';
import { appUrls, env, isProduction, trustedOrigins } from '@/server/env';

function buildAuth(): KitstakAuth {
  const ipAddress = ipAddressFromTrustProxy(env.TRUST_PROXY);
  return createAuth({
    auditSource: 'pulse',
    // Better auth keeps its own tables in core and runs before a workspace is known.
    db: systemDb,
    schema,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: trustedOrigins(),
    useSecureCookies: isProduction(),
    ...(env.AUTH_COOKIE_DOMAIN ? { cookieDomain: env.AUTH_COOKIE_DOMAIN } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    // Accounts are created on the portal; Projects only signs people in.
    disableSignUp: true,
    // Billing rules for the shared organization endpoints (docs/billing/CONTRACTS.md section
    // 15.2): the seat limit on invites and joins (Pulse alone covers up to 5 seats), and no
    // deleting an org with a running plan. These read `core` tables, like the rest of sign in.
    organization: billingOrganizationOptions({
      db: systemDb,
      portalUrl: appUrls().portal,
      allowAll: entitlementsAllowAll,
      // Lets the invite link prove the mailbox, so an invited person is not asked for a code.
      inviteSecret: env.BETTER_AUTH_SECRET,
    }),
  });
}

export type Auth = KitstakAuth;

let instance: Auth | undefined;

function getAuth(): Auth {
  instance ??= buildAuth();
  return instance;
}

/**
 * Lazily-initialised auth handle. Construction reads the server environment, so it must not
 * happen at import time: `next build` imports every route module, and a build has no secrets.
 */
export const auth: Auth = new Proxy({} as Auth, {
  get(_target, property) {
    return Reflect.get(getAuth(), property);
  },
  has(_target, property) {
    return property in getAuth();
  },
});

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];
