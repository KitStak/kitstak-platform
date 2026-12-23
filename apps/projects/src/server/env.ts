/**
 * Zod-validated server environment (portal pattern). Validation is lazy (first property access)
 * so tooling that only imports the module graph does not crash; real use fails fast listing
 * every invalid variable.
 */
import { z } from 'zod';
import { createServerEnv, envFields, siblingAppUrls } from '@kitstak/auth/server-env';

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
  NEXT_PUBLIC_PULSE_URL: envFields.siblingUrl('pulse'),
  NEXT_PUBLIC_CREW_URL: envFields.siblingUrl('crew'),
  NEXT_PUBLIC_LEDGER_URL: envFields.siblingUrl('ledger'),
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.kitstak.app'),
  TRUST_PROXY: envFields.trustProxy,
  /** Org that owns the single-tenant WMS install; WMS links are only offered to it. */
  WMS_PLATFORM_ORG_SLUG: z.string().min(1).default('kitstak'),
  /** The store of files an earlier release kept in Vercel Blob. New files go to the documents service. */
  BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: envFields.cronSecret,
  DB_POOL_MAX: envFields.dbPoolMax(5),
});

export type ServerEnv = z.infer<typeof envSchema>;

const server = createServerEnv(envSchema, {
  siblingOrigins: (current) => [
    current.NEXT_PUBLIC_PORTAL_URL,
    current.NEXT_PUBLIC_CRM_URL,
    current.NEXT_PUBLIC_WMS_URL,
    current.NEXT_PUBLIC_PULSE_URL,
    current.NEXT_PUBLIC_CREW_URL,
    current.NEXT_PUBLIC_LEDGER_URL,
  ],
  devPorts: [3400, 3440],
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
  return siblingAppUrls(
    'projects',
    {
      portal: current.NEXT_PUBLIC_PORTAL_URL,
      crm: current.NEXT_PUBLIC_CRM_URL,
      wms: current.NEXT_PUBLIC_WMS_URL,
      projects: appUrl(),
      pulse: current.NEXT_PUBLIC_PULSE_URL,
      crew: current.NEXT_PUBLIC_CREW_URL,
      ledger: current.NEXT_PUBLIC_LEDGER_URL,
    },
    { handoffFrom: 'projects' },
  );
}

/** KitStak Crew's origin (docs/crew/SPEC.md 8.7): deep links into Crew. */
export function crewUrl(): string {
  return getEnv().NEXT_PUBLIC_CREW_URL.replace(/\/+$/, '');
}

/** KitStak Ledger's origin (docs/ledger/SPEC.md 9.5): the chip on a task Ledger made opens the invoice or the close there. */
export function ledgerUrl(): string {
  return getEnv().NEXT_PUBLIC_LEDGER_URL.replace(/\/+$/, '');
}

/** All origins allowed to perform mutating requests (own URL + sibling apps + extras). */
export const trustedOrigins: () => string[] = server.trustedOrigins;
