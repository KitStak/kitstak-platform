/**
 * Zod-validated server environment (portal pattern). Validation is lazy (first property access)
 * so tooling that only imports the module graph does not crash; real use fails fast listing
 * every invalid variable.
 */
import { isTimeZone } from '@/lib/time-zone';
import { z } from 'zod';
import { createServerEnv, envFields, postgresUrl, siblingAppUrls } from '@kitstak/auth/server-env';

const envSchema = z.object({
  // Only used when provisioning new books without organization defaults.
  LEDGER_DEFAULT_TIMEZONE: z
    .string()
    .refine(isTimeZone, 'Expected an IANA time zone')
    .default('America/Chicago'),
  LEDGER_DEFAULT_CURRENCY: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('USD'),
  NODE_ENV: envFields.nodeEnv,
  DATABASE_URL: envFields.databaseUrl,
  BETTER_AUTH_SECRET: envFields.betterAuthSecret,
  BETTER_AUTH_URL: envFields.betterAuthUrl,
  NEXT_PUBLIC_APP_URL: envFields.appUrl,
  TRUSTED_ORIGINS: envFields.trustedOrigins,
  NEXT_PUBLIC_PORTAL_URL: envFields.siblingUrl('portal'),
  NEXT_PUBLIC_CRM_URL: envFields.siblingUrl('crm'),
  NEXT_PUBLIC_WMS_URL: envFields.siblingUrl('wms'),
  NEXT_PUBLIC_PROJECTS_URL: envFields.siblingUrl('projects'),
  NEXT_PUBLIC_PULSE_URL: envFields.siblingUrl('pulse'),
  NEXT_PUBLIC_CREW_URL: envFields.siblingUrl('crew'),
  ENTITLEMENTS_DEV_ALLOW_ALL: z.string().optional(),
  /** 32 byte key (base64 or hex) for provider tokens, AES-256-GCM. Needed to connect QuickBooks (SPEC 8.2). */
  LEDGER_INTEGRATION_KEY: z.string().optional(),
  /** The QuickBooks Online app of whoever runs KitStak (developer.intuit.com). All four are needed to connect. */
  QBO_CLIENT_ID: z.string().optional(),
  QBO_CLIENT_SECRET: z.string().optional(),
  /** Absolute URL of `/api/v1/oauth/qbo/callback` on this app, exactly as registered with Intuit. */
  QBO_REDIRECT_URI: z.string().optional(),
  QBO_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  /** The webhook verifier token from the Intuit app; webhooks are refused without it. */
  QBO_WEBHOOK_VERIFIER: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_REPLY_TO: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.kitstak.app'),
  TRUST_PROXY: envFields.trustProxy,
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: envFields.cronSecret,
  DB_POOL_MAX: envFields.dbPoolMax(5),
  /**
   * `1` turns the database guard on: every query runs as the plain role `ledger_app` with the
   * workspace set, so row level security applies to the app (CONTRACTS section 12, rule 13).
   * Always on in production, whatever this says; elsewhere off when unset. Needs migration 0000. `GET /api/health` with the health token shows
   * `guard: { on, active, ready, reason }`. If the login cannot use the role, production
   * refuses workspace statements; elsewhere they run as the login role (see `src/server/db.ts`).
   * Read straight from `process.env` in `src/server/db/scope.ts`; listed here so it is documented.
   */
  LEDGER_DB_GUARD: z.string().optional(),
  /**
   * Optional, for the two login setup (CONTRACTS section 12, rule 13): the owner login. When set,
   * `DATABASE_URL` is a login that owns nothing and may only become `ledger_app`, and the work that
   * runs as the owner (`asSystem`, better auth, the guard off) uses this URL. Unset: one login.
   */
  LEDGER_OWNER_DATABASE_URL: postgresUrl('LEDGER_OWNER_DATABASE_URL').optional(),
  /** Optional token that unlocks the detailed `GET /api/health` answer (header `x-health-token`). Same rule as CRM. */
  HEALTH_TOKEN: envFields.healthToken,
});

export type ServerEnv = z.infer<typeof envSchema>;

const server = createServerEnv(envSchema, {
  siblingOrigins: (current) => [
    current.NEXT_PUBLIC_PORTAL_URL,
    current.NEXT_PUBLIC_CRM_URL,
    current.NEXT_PUBLIC_WMS_URL,
    current.NEXT_PUBLIC_PROJECTS_URL,
    current.NEXT_PUBLIC_PULSE_URL,
    current.NEXT_PUBLIC_CREW_URL,
  ],
  devPorts: [3700, 3720],
});
const { getEnv } = server;

/** On a Vercel preview the sign in addresses are this preview's own (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md). */
export const loadEnv: (source?: NodeJS.ProcessEnv) => ServerEnv = server.loadEnv;

/** Lazily validated, read-only view of the server environment. */
export const env: Readonly<ServerEnv> = server.env;

export const isProduction: () => boolean = server.isProduction;

/** This app's public origin. */
export const appUrl: () => string = server.appUrl;

export interface AppUrls {
  readonly portal: string;
  readonly crm: string;
  readonly wms: string;
  readonly projects: string;
  readonly pulse: string;
  readonly crew: string;
  readonly ledger: string;
}

/** Absolute URLs of every KitStak app (app switcher, deep links). */
export function appUrls(): AppUrls {
  const current = getEnv();
  return siblingAppUrls('ledger', {
    portal: current.NEXT_PUBLIC_PORTAL_URL,
    crm: current.NEXT_PUBLIC_CRM_URL,
    wms: current.NEXT_PUBLIC_WMS_URL,
    projects: current.NEXT_PUBLIC_PROJECTS_URL,
    pulse: current.NEXT_PUBLIC_PULSE_URL,
    crew: current.NEXT_PUBLIC_CREW_URL,
    ledger: appUrl(),
  });
}

/** All origins allowed to perform mutating requests (own URL + sibling apps + extras). */
export const trustedOrigins: () => string[] = server.trustedOrigins;
