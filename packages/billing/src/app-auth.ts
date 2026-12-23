/**
 * The runtime Better Auth instance of a product app (T-13): the shared `@kitstak/auth` factory
 * with the billing rules for the organization endpoints, behind a handle that builds it on first
 * use. Crew, Ledger, Pulse, Projects and CRM bind it in their `server/auth.ts`.
 *
 * It lives here and not in `@kitstak/auth` because this package already depends on
 * `@kitstak/auth`; the other direction would be a package cycle.
 *
 * Everything that differs between the apps is a named option. Nothing has a default, so no app
 * takes another app's behaviour by leaving a line out. The WMS and the Portal keep their own
 * wrappers (sign in gate, password policy, email codes, social sign in).
 */
import { createAuth, ipAddressFromTrustProxy, type CreateAuthOptions, type KitstakAuth } from '@kitstak/auth';
// The barrel, the same module the apps import, so there is one `billingOrganizationOptions`.
import { billingOrganizationOptions, type BillingDb } from './server';

/** What is read from the server environment. Asked for on first use, never at import time. */
export interface AppAuthSettings {
  /** `BETTER_AUTH_SECRET`. Also signs the invite link proof. */
  readonly secret: string;
  /** The app's own origin (`BETTER_AUTH_URL`). */
  readonly baseURL: string;
  readonly trustedOrigins: string[];
  readonly useSecureCookies: boolean;
  /** `AUTH_COOKIE_DOMAIN`. Empty or missing: the cookie stays on the app's own host. */
  readonly cookieDomain: string | undefined;
  /** `TRUST_PROXY`, read by `ipAddressFromTrustProxy`. */
  readonly trustProxy: string | undefined;
  /** Where invite links and billing links point. */
  readonly portalUrl: string;
}

export interface AppAuthOptions {
  readonly auditSource: NonNullable<CreateAuthOptions['auditSource']>;
  /** The handle Better Auth and the billing rules both use. They read `core` tables. */
  readonly db: CreateAuthOptions['db'] & BillingDb;
  readonly schema: CreateAuthOptions['schema'];
  /** True where accounts are only made on the Portal. CRM keeps sign up for invites. */
  readonly disableSignUp: boolean;
  readonly allowAll: () => boolean;
  readonly settings: () => AppAuthSettings;
}

function buildAppAuth(options: AppAuthOptions): KitstakAuth {
  const settings = options.settings();
  const ipAddress = ipAddressFromTrustProxy(settings.trustProxy);
  return createAuth({
    auditSource: options.auditSource,
    db: options.db,
    schema: options.schema,
    secret: settings.secret,
    baseURL: settings.baseURL,
    trustedOrigins: settings.trustedOrigins,
    useSecureCookies: settings.useSecureCookies,
    ...(settings.cookieDomain ? { cookieDomain: settings.cookieDomain } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(options.disableSignUp ? { disableSignUp: true } : {}),
    // Billing rules for the shared organization endpoints (docs/billing/CONTRACTS.md section
    // 15.2): the seat limit on invites and joins.
    organization: billingOrganizationOptions({
      db: options.db,
      portalUrl: settings.portalUrl,
      allowAll: options.allowAll,
      // Lets the invite link prove the mailbox, so an invited person is not asked for a code.
      inviteSecret: settings.secret,
    }),
  });
}

/**
 * The lazily built auth handle. Building reads the server environment, so it must not happen at
 * import time: `next build` imports every route module, and a build has no secrets. The instance
 * is built once per handle, so once per process for an app that binds it in one module.
 */
export function createAppAuth(options: AppAuthOptions): KitstakAuth {
  let instance: KitstakAuth | undefined;
  const getAuth = (): KitstakAuth => {
    instance ??= buildAppAuth(options);
    return instance;
  };
  return new Proxy({} as KitstakAuth, {
    get(_target, property) {
      return Reflect.get(getAuth(), property);
    },
    has(_target, property) {
      return property in getAuth();
    },
  });
}
