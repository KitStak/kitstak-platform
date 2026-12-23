/**
 * Zod-validated server environment (portal pattern, docs/crew/SPEC.md section 1). Validation is
 * lazy (first property access) so tooling that only imports the module graph does not crash; real
 * use fails fast listing every invalid variable.
 */
import { z } from 'zod';
import { createServerEnv, envFields, postgresUrl, siblingAppUrls } from '@kitstak/auth/server-env';

const envSchema = z.object({
  NODE_ENV: envFields.nodeEnv,
  DATABASE_URL: envFields.databaseUrl,
  /** Direct (non pooled) URL for migrations. Read by scripts/db-migrate.ts; listed here so it is documented. */
  DIRECT_URL: postgresUrl('DIRECT_URL').optional(),
  BETTER_AUTH_SECRET: envFields.betterAuthSecret,
  BETTER_AUTH_URL: envFields.betterAuthUrl,
  NEXT_PUBLIC_APP_URL: envFields.appUrl,
  TRUSTED_ORIGINS: envFields.trustedOrigins,
  NEXT_PUBLIC_PORTAL_URL: envFields.siblingUrl('portal'),
  NEXT_PUBLIC_CRM_URL: envFields.siblingUrl('crm'),
  NEXT_PUBLIC_WMS_URL: envFields.siblingUrl('wms'),
  NEXT_PUBLIC_PROJECTS_URL: envFields.siblingUrl('projects'),
  NEXT_PUBLIC_PULSE_URL: envFields.siblingUrl('pulse'),
  NEXT_PUBLIC_LEDGER_URL: envFields.siblingUrl('ledger'),
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.kitstak.app'),
  TRUST_PROXY: envFields.trustProxy,
  /**
   * `1` or `true`: every org can open every app (local default). Unset or anything else: the plan
   * gate is enforced in every environment. Read by `entitlementsAllowAll` in `src/server/entitlements.ts`; listed here so it is documented.
   */
  ENTITLEMENTS_DEV_ALLOW_ALL: z.string().optional(),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: envFields.cronSecret,
  DB_POOL_MAX: envFields.dbPoolMax(5),
  /**
   * `1` turns the database guard on: every query runs as the plain role `crew_app` with the
   * workspace set, so row level security applies to the app (the PULSE_DB_GUARD rule). Production
   * has it always on, whatever this says; elsewhere off when unset. Read straight from `process.env` in `src/server/db/scope.ts`; listed here so it is documented.
   */
  CREW_DB_GUARD: z.string().optional(),
  /** Optional, the two login setup (same as PULSE_OWNER_DATABASE_URL): the owner login for asSystem and better auth. */
  CREW_OWNER_DATABASE_URL: postgresUrl('CREW_OWNER_DATABASE_URL').optional(),
  /** Optional token that unlocks the detailed `GET /api/health` answer (header `x-health-token`). */
  HEALTH_TOKEN: envFields.healthToken,
  /**
   * Optional secret that seals each tablet's RSA private key (queued kiosk PINs, SPEC 6.2). Without it the
   * seal key comes from BETTER_AUTH_SECRET. Changing it makes every tablet need a new link.
   */
  CREW_KIOSK_PRIVATE_KEY: z.string().optional(),
  /** Optional: card copies and punch photos in Vercel Blob. Not read today: the bytes are kept by the documents service. */
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  /** Optional: schedule notices through @kitstak/mail (Phase 2). */
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
});

export type ServerEnv = z.infer<typeof envSchema>;

/** Personal dev servers run on 3800 (the main one) to 3820. */
export const DEV_PORT_FIRST = 3800;
export const DEV_PORT_LAST = 3820;

const server = createServerEnv(envSchema, {
  siblingOrigins: (current) => [
    current.NEXT_PUBLIC_PORTAL_URL,
    current.NEXT_PUBLIC_CRM_URL,
    current.NEXT_PUBLIC_WMS_URL,
    current.NEXT_PUBLIC_PROJECTS_URL,
    current.NEXT_PUBLIC_PULSE_URL,
    current.NEXT_PUBLIC_LEDGER_URL,
  ],
  devPorts: [DEV_PORT_FIRST, DEV_PORT_LAST],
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
  readonly ledger: string;
  readonly crew: string;
}

/** Absolute URLs of every KitStak app (app switcher, deep links). */
export function appUrls(): AppUrls {
  const current = getEnv();
  return siblingAppUrls('crew', {
    portal: current.NEXT_PUBLIC_PORTAL_URL,
    crm: current.NEXT_PUBLIC_CRM_URL,
    wms: current.NEXT_PUBLIC_WMS_URL,
    projects: current.NEXT_PUBLIC_PROJECTS_URL,
    pulse: current.NEXT_PUBLIC_PULSE_URL,
    ledger: current.NEXT_PUBLIC_LEDGER_URL,
    crew: appUrl(),
  });
}

/** All origins allowed to perform mutating requests (own URL + sibling apps + extras). */
export const trustedOrigins: () => string[] = server.trustedOrigins;
