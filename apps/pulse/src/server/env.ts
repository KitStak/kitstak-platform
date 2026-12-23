/**
 * Zod-validated server environment (portal pattern). Validation is lazy (first property access)
 * so tooling that only imports the module graph does not crash; real use fails fast listing
 * every invalid variable.
 */
import { z } from 'zod';
import { createServerEnv, envFields, postgresUrl, siblingAppUrls } from '@kitstak/auth/server-env';

const envSchema = z.object({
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
  NEXT_PUBLIC_CREW_URL: envFields.siblingUrl('crew'),
  NEXT_PUBLIC_LEDGER_URL: envFields.siblingUrl('ledger'),
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.kitstak.app'),
  TRUST_PROXY: envFields.trustProxy,
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: envFields.cronSecret,
  DB_POOL_MAX: envFields.dbPoolMax(5),
  /**
   * Mandatory in production. Set to 1 elsewhere to use pulse_app. Requires 0009 and 0012.
   * A failed role check blocks production workspace queries and degrades GET /api/health.
   * Read straight from `process.env` in `src/server/db/scope.ts`; listed here so it is documented.
   */
  PULSE_DB_GUARD: z.string().optional(),
  /**
   * Optional, for the two login setup (CONTRACTS section 12, rule 13): the owner login. When set,
   * `DATABASE_URL` is a login that owns nothing and may only become `pulse_app`, and the work that
   * runs as the owner (`asSystem`, better auth, the guard off) uses this URL. Unset: one login.
   */
  PULSE_OWNER_DATABASE_URL: postgresUrl('PULSE_OWNER_DATABASE_URL').optional(),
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
    current.NEXT_PUBLIC_CREW_URL,
    current.NEXT_PUBLIC_LEDGER_URL,
  ],
  devPorts: [3500, 3520],
});
const { getEnv } = server;

/** On a Vercel preview the sign in addresses are this preview's own (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md). */
export const loadEnv: (source?: NodeJS.ProcessEnv) => ServerEnv = server.loadEnv;

/** Lazily validated, read-only view of the server environment. */
export const env: Readonly<ServerEnv> = server.env;

export const isProduction: () => boolean = server.isProduction;

/** This app's public origin. */
export const appUrl: () => string = server.appUrl;

/** Absolute URLs of every KitStak app (app switcher, deep links). */
export function appUrls(): {
  portal: string;
  crm: string;
  wms: string;
  projects: string;
  pulse: string;
  crew: string;
  ledger: string;
} {
  const current = getEnv();
  return siblingAppUrls('pulse', {
    portal: current.NEXT_PUBLIC_PORTAL_URL,
    crm: current.NEXT_PUBLIC_CRM_URL,
    wms: current.NEXT_PUBLIC_WMS_URL,
    projects: current.NEXT_PUBLIC_PROJECTS_URL,
    pulse: appUrl(),
    crew: current.NEXT_PUBLIC_CREW_URL,
    ledger: current.NEXT_PUBLIC_LEDGER_URL,
  });
}

/** KitStak Crew's origin (docs/crew/SPEC.md 8.7): deep links into Crew. */
export function crewUrl(): string {
  return getEnv().NEXT_PUBLIC_CREW_URL.replace(/\/+$/, '');
}

/** All origins allowed to perform mutating requests (own URL + sibling apps + extras). */
export const trustedOrigins: () => string[] = server.trustedOrigins;
