/**
 * Runtime Better Auth instance for the CRM (email + password, organizations, DB sessions):
 * this app's binding of the shared wrapper (`createAppAuth` in `@kitstak/billing/app-auth`,
 * over the `@kitstak/auth` factory, blueprint §1.3). Cookie names, session TTLs, rate-limit rules and the organization
 * plugin are package behaviour, so the session cookie minted here works on every origin.
 *
 * CRM supplies its own Drizzle schema and the Portal origin its invite links use.
 * Better Auth's client IP rule follows TRUST_PROXY (NEW-3, the same contract as WMS clientIp):
 * on Vercel the defaults are safe; behind nginx or Cloudflare set the trusted proxies, or the
 * shared core.rate_limit bucket answers 429 to everyone.
 * Server-only. Route handler: `src/app/api/auth/[...all]/route.ts`.
 */
import 'server-only';
import { inviteOrigin } from './invite-origin';
import type { KitstakAuth } from '@kitstak/auth';
import { createAppAuth } from '@kitstak/billing/app-auth';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { entitlementsAllowAll } from '@/server/entitlements';
import { env, isProduction, trustedOrigins } from '@/server/env';

export type Auth = KitstakAuth;

/** Built on first use, once per process: a build imports this module and has no secrets. */
export const auth: Auth = createAppAuth({
  auditSource: 'crm',
  db,
  schema,
  // CRM keeps sign up for invites and onboarding.
  disableSignUp: false,
  allowAll: entitlementsAllowAll,
  settings: () => ({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: trustedOrigins(),
    useSecureCookies: isProduction(),
    cookieDomain: env.AUTH_COOKIE_DOMAIN,
    trustProxy: env.TRUST_PROXY,
    portalUrl: inviteOrigin(),
  }),
});

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];
