/**
 * Runtime Better Auth instance for KitStak Ledger: this app's binding of the shared wrapper
 * (`createAppAuth` in `@kitstak/billing/app-auth`, over the `@kitstak/auth` factory,
 * BLUEPRINT.md §1.1/§6). Cookie names, session TTLs, rate-limit rules and the organization
 * plugin are package behaviour, so the session cookie minted here works on every origin.
 *
 * Sign-up stays on the portal (the front door): this app sets disableSignUp.
 * Server-only. Route handler: `src/app/api/auth/[...all]/route.ts`.
 */
import 'server-only';
import type { KitstakAuth } from '@kitstak/auth';
import { createAppAuth } from '@kitstak/billing/app-auth';
import * as schema from '@kitstak/db/schema';
import { systemDb } from '@/server/db/system';
import { entitlementsAllowAll } from '@/server/entitlements';
import { appUrls, env, isProduction, trustedOrigins } from '@/server/env';

export type Auth = KitstakAuth;

/** Built on first use, once per process: a build imports this module and has no secrets. */
export const auth: Auth = createAppAuth({
  auditSource: 'ledger',
  // Better auth keeps its own tables in core and runs before a workspace is known.
  db: systemDb,
  schema,
  // Accounts are created on the portal; Ledger only signs people in.
  disableSignUp: true,
  allowAll: entitlementsAllowAll,
  settings: () => ({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: trustedOrigins(),
    useSecureCookies: isProduction(),
    cookieDomain: env.AUTH_COOKIE_DOMAIN,
    trustProxy: env.TRUST_PROXY,
    portalUrl: appUrls().portal,
  }),
});

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];
