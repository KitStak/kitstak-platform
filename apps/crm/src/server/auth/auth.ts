/**
 * Runtime Better Auth instance (email + password, organizations, DB sessions).
 * Thin wrapper over the shared `@kitstak/auth` factory (blueprint §1.3): CRM supplies its
 * Drizzle db/schema, env-derived secrets/origins; the org-metadata guard, cookie
 * names, session TTLs, rate-limit rules and the organization plugin are package behaviour
 * shared with every KitStak app (`nextCookies()` stays the last plugin inside the factory).
 * Server-only. Route handler: `src/app/api/auth/[...all]/route.ts`.
 */
import 'server-only';
import { createAuth, ipAddressFromTrustProxy, type KitstakAuth } from '@kitstak/auth';
import { billingOrganizationOptions } from '@kitstak/billing/server';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { entitlementsAllowAll } from '@/server/entitlements';
import { env, isProduction, trustedOrigins } from '@/server/env';

function buildAuth(): KitstakAuth {
  // NEW-3: Better Auth's rate-limit/session IP resolution follows TRUST_PROXY (same
  // contract as WMS clientIp). On Vercel the defaults are safe; behind nginx/CF set
  // trusted proxies or the shared core.rate_limit bucket 429s everyone.
  const ipAddress = ipAddressFromTrustProxy(env.TRUST_PROXY);
  return createAuth({
    db,
    schema,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: trustedOrigins(),
    useSecureCookies: isProduction(),
    ...(env.AUTH_COOKIE_DOMAIN ? { cookieDomain: env.AUTH_COOKIE_DOMAIN } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    // Billing rules for the shared organization endpoints (docs/billing/CONTRACTS.md section
    // 15.2): the seat limit on invites and joins, and no deleting an org with a running plan.
    organization: billingOrganizationOptions({
      db,
      portalUrl: (process.env.NEXT_PUBLIC_PORTAL_URL?.trim() || 'http://localhost:3300').replace(/\/+$/, ''),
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
