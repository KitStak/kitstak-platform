/**
 * Zod-validated server environment (portal flavor of apps/crm/src/server/env.ts).
 * Validation is lazy (first property access) so tooling that only imports the module
 * graph does not crash; real use fails fast listing every invalid variable.
 */
import { z } from 'zod';
import { createServerEnv, envFields } from '@kitstak/auth/server-env';

/** An optional string where an empty value (a blank line in an env file) means "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim() ?? '';
    return trimmed === '' ? undefined : trimmed;
  });

const envSchema = z.object({
  NODE_ENV: envFields.nodeEnv,
  DATABASE_URL: envFields.databaseUrl,
  BETTER_AUTH_SECRET: envFields.betterAuthSecret,
  BETTER_AUTH_URL: envFields.betterAuthUrl,
  NEXT_PUBLIC_APP_URL: envFields.appUrl,
  TRUSTED_ORIGINS: envFields.trustedOrigins,
  /** Launcher tile targets (BLUEPRINT.md §6). Absolute origins of the sibling apps. */
  NEXT_PUBLIC_CRM_URL: envFields.siblingUrl('crm'),
  NEXT_PUBLIC_WMS_URL: envFields.siblingUrl('wms'),
  NEXT_PUBLIC_PROJECTS_URL: envFields.siblingUrl('projects'),
  NEXT_PUBLIC_PULSE_URL: envFields.siblingUrl('pulse'),
  /** KitStak Crew origin (launcher tile, palette entry and guide steps; docs/crew/SPEC.md 8.7). */
  NEXT_PUBLIC_CREW_URL: envFields.siblingUrl('crew'),
  /** KitStak Ledger origin (launcher tile, money tiles and guide steps; docs/ledger/SPEC.md 9.7). */
  NEXT_PUBLIC_LEDGER_URL: envFields.siblingUrl('ledger'),
  /**
   * Cookie domain for cross-subdomain SSO (`.kitstak.io` in prod). Leave unset in dev:
   * localhost ports already share host-only `kitstak.*` cookies (BLUEPRINT.md §1.2).
   */
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.kitstak.io'),
  /** Client-IP trust for Better Auth's shared DB rate limiter (same contract as CRM/WMS). */
  TRUST_PROXY: envFields.trustProxy,
  /**
   * Slug of the org that owns the (single-tenant) WMS install. The launcher's setup
   * guide shows WMS steps only for this org: WMS tables are not org-scoped, so reading
   * them for any other org would leak the install's state (docs/integration/ONBOARDING.md).
   */
  WMS_PLATFORM_ORG_SLUG: z.string().min(1).default('kitstak'),
  DB_POOL_MAX: envFields.dbPoolMax(5),

  // Signup and billing (docs/billing/CONTRACTS.md section 16.1). All optional. Secrets are read
  // here and from nowhere else; none of them ever belongs in the repo.
  /**
   * Stripe secret key. Absent outside production: the built in test gateway runs and screens say
   * "Test mode". Absent in production: billing is off and says so. Never a fake charge.
   */
  STRIPE_SECRET_KEY: optionalText,
  /** Signing secret (whsec_...) of the portal webhook endpoint. Required together with the key. */
  STRIPE_WEBHOOK_SECRET: optionalText,
  /** Billing Portal configuration id (bpc_...) from `pnpm -F @kitstak/billing stripe:setup apply`. */
  STRIPE_PORTAL_CONFIGURATION_ID: optionalText,
  /** `1` turns Stripe Tax on. Off by default: Stripe Tax needs registrations set in the account. */
  STRIPE_AUTOMATIC_TAX: optionalText,
  /** Optional fixed signing secret for the test gateway. Default: derived from BETTER_AUTH_SECRET. */
  BILLING_TEST_WEBHOOK_SECRET: optionalText,
  /** Bearer secret for the billing jobs tick route. Required in production. */
  CRON_SECRET: optionalText,
  /** `resend` or `outbox`. Default: Resend when its key is set, else the dev outbox outside production. */
  EMAIL_PROVIDER: z.enum(['resend', 'outbox']).optional(),
  RESEND_API_KEY: optionalText,
  /** For example `KitStak <billing@your-domain>`. Required for Resend. Set at go live. */
  EMAIL_FROM: optionalText,
  EMAIL_REPLY_TO: optionalText,
  /** Google sign in. The button shows only when both are set. */
  GOOGLE_CLIENT_ID: optionalText,
  GOOGLE_CLIENT_SECRET: optionalText,
  /** Microsoft sign in. The button shows only when id and secret are set. Tenant defaults to `common`. */
  MICROSOFT_CLIENT_ID: optionalText,
  MICROSOFT_CLIENT_SECRET: optionalText,
  MICROSOFT_TENANT_ID: optionalText,
  /**
   * Who sells: printed in the "From" block of every invoice on screen. The name defaults to the
   * company that holds the Stripe account. The address (parts split with `|`) and the tax ID are
   * left out until the owner sets them. Nothing is made up.
   */
  BILLING_SELLER_NAME: optionalText,
  BILLING_SELLER_ADDRESS: optionalText,
  BILLING_SELLER_TAX_ID: optionalText,
  /**
   * Billing help, shown at the foot of every billing page. The address defaults to the one the
   * marketing site publishes. The reply time ("1 business day") is a promise only the owner can
   * make: the page says "We reply within ..." only once it is set here. Nothing is made up.
   */
  BILLING_SUPPORT_EMAIL: z.email().default('hello@kitstak.com'),
  BILLING_SUPPORT_REPLY_TIME: optionalText,
  /** Marketing site origin, for "Talk to us" and pricing links. */
  // The marketing site ("Talk to us", Terms, Privacy, pricing). With no value set, local dev uses the
  // local site on port 3600 (docs/billing/DEV.md), so those links never leave the machine. Production
  // uses the real site.
  NEXT_PUBLIC_SITE_URL: z
    .url()
    .default(process.env.NODE_ENV === 'production' ? 'https://kitstak.com' : 'http://localhost:3600'),
  /** Legal links on the signup and sign in screens. Default: the Terms and Privacy pages of the marketing site. */
  NEXT_PUBLIC_TERMS_URL: z.url().optional(),
  NEXT_PUBLIC_PRIVACY_URL: z.url().optional(),
});

export type ServerEnv = z.infer<typeof envSchema>;

/** The Portal trusts no sibling origin and no extra local ports. */
const server = createServerEnv(envSchema);
const { getEnv } = server;

/**
 * Parse and validate `process.env`. Throws a single readable error on failure. On a Vercel preview the
 * sign in addresses are this preview's own (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md).
 */
export const loadEnv: (source?: NodeJS.ProcessEnv) => ServerEnv = server.loadEnv;

/** Lazily validated, read-only view of the server environment. */
export const env: Readonly<ServerEnv> = server.env;

export const isProduction: () => boolean = server.isProduction;

/**
 * Terms and Privacy links. Default: the pages on the marketing site, which carry the billing rules
 * (renewal, canceling, refunds, tax) and the site's own header, not an app's navigation.
 */
export function legalUrls(): { terms: string; privacy: string } {
  const current = getEnv();
  const site = current.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, '');
  return {
    terms: current.NEXT_PUBLIC_TERMS_URL ?? `${site}/terms`,
    privacy: current.NEXT_PUBLIC_PRIVACY_URL ?? `${site}/privacy`,
  };
}

/** All origins allowed to perform mutating requests (own URL + extras). */
export const trustedOrigins: () => string[] = server.trustedOrigins;
