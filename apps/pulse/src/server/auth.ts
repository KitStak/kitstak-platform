import 'server-only';
import type { KitstakAuth } from '@kitstak/auth';
import { productAuth } from '@kitstak/auth/product-auth';
import { billingOrganizationOptions } from '@kitstak/billing/server';
import * as schema from '@kitstak/db/schema';
import { systemDb } from '@/server/db/system';
import { entitlementsAllowAll } from '@/server/entitlements';
import { appUrls, env, isProduction, trustedOrigins } from '@/server/env';

export type Auth = KitstakAuth;

export const auth: Auth = productAuth(() => ({
  db: systemDb,
  schema,
  env,
  trustedOrigins: trustedOrigins(),
  useSecureCookies: isProduction(),
  organization: billingOrganizationOptions({
    db: systemDb,
    portalUrl: appUrls().portal,
    allowAll: entitlementsAllowAll,
    inviteSecret: env.BETTER_AUTH_SECRET,
  }),
}));

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];
