/**
 * Zod-validated server environment (portal pattern, docs/crew/SPEC.md section 1). Validation is
 * lazy (first property access) so tooling that only imports the module graph does not crash; real
 * use fails fast listing every invalid variable.
 */
import { z } from 'zod';
import { withVercelPreviewOrigins } from '@kitstak/auth/vercel-preview';
import { defaultAppOrigin, resolveAppOrigin } from '@kitstak/ui/app-urls';

const commaList = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

const postgresUrl = (name: string) =>
  z.string().refine((value) => /^postgres(ql)?:\/\//.test(value), `${name} must be a postgres:// URL`);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'DATABASE_URL must be a postgres:// URL'),
  /** Direct (non pooled) URL for migrations. Read by scripts/db-migrate.ts; listed here so it is documented. */
  DIRECT_URL: postgresUrl('DIRECT_URL').optional(),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.url('BETTER_AUTH_URL must be an absolute URL'),
  NEXT_PUBLIC_APP_URL: z.url().optional(),
  TRUSTED_ORIGINS: commaList,
  NEXT_PUBLIC_PORTAL_URL: z.url().default(defaultAppOrigin('portal')),
  NEXT_PUBLIC_CRM_URL: z.url().default(defaultAppOrigin('crm')),
  NEXT_PUBLIC_WMS_URL: z.url().default(defaultAppOrigin('wms')),
  NEXT_PUBLIC_PROJECTS_URL: z.url().default(defaultAppOrigin('projects')),
  NEXT_PUBLIC_PULSE_URL: z.url().default(defaultAppOrigin('pulse')),
  NEXT_PUBLIC_LEDGER_URL: z.url().default(defaultAppOrigin('ledger')),
  AUTH_COOKIE_DOMAIN: z
    .string()
    .regex(
      /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
      'AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.app (no scheme, no port)',
    )
    .optional(),
  TRUST_PROXY: z.string().optional(),
  /**
   * `1` or `true`: every org can open every app (local default). Unset or anything else: the plan
   * gate is enforced in every environment. Read by `entitlementsAllowAll` in `src/server/entitlements.ts`; listed here so it is documented.
   */
  ENTITLEMENTS_DEV_ALLOW_ALL: z.string().optional(),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: z.string().min(16).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(5),
  /**
   * `1` turns the database guard on: every query runs as the plain role `crew_app` with the
   * workspace set, so row level security applies to the app (the PULSE_DB_GUARD rule). Production
   * has it always on, whatever this says; elsewhere off when unset. Read straight from `process.env` in `src/server/db/scope.ts`; listed here so it is documented.
   */
  CREW_DB_GUARD: z.string().optional(),
  /** Optional, the two login setup (same as PULSE_OWNER_DATABASE_URL): the owner login for asSystem and better auth. */
  CREW_OWNER_DATABASE_URL: postgresUrl('CREW_OWNER_DATABASE_URL').optional(),
  /** Optional token that unlocks the detailed `GET /api/health` answer (header `x-health-token`). */
  HEALTH_TOKEN: z.string().min(24, 'HEALTH_TOKEN must be at least 24 characters').optional(),
  /**
   * Optional secret that seals each tablet's RSA private key (queued kiosk PINs, SPEC 6.2). Without it the
   * seal key comes from BETTER_AUTH_SECRET. Changing it makes every tablet need a new link.
   */
  CREW_KIOSK_PRIVATE_KEY: z.string().optional(),
  /** Optional: card copies and punch photos in Vercel Blob. Without it the bytes go into crew.attachments.data. */
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  /** Optional: schedule notices through @kitstak/mail (Phase 2). */
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
});

export type ServerEnv = z.infer<typeof envSchema>;

let cached: ServerEnv | undefined;

/** On a Vercel preview the sign in addresses are this preview's own (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const result = envSchema.safeParse(withVercelPreviewOrigins(source));
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid server environment configuration:\n${issues}`);
  }
  return result.data;
}

function getEnv(): ServerEnv {
  cached ??= loadEnv();
  return cached;
}

/** Lazily validated, read-only view of the server environment. */
export const env: Readonly<ServerEnv> = new Proxy({} as ServerEnv, {
  get(_target, property: string | symbol) {
    return getEnv()[property as keyof ServerEnv];
  },
  has(_target, property: string | symbol) {
    return property in getEnv();
  },
  set() {
    throw new Error('env is read-only');
  },
});

export const isProduction = (): boolean => getEnv().NODE_ENV === 'production';

/** This app's public origin. */
export function appUrl(): string {
  const current = getEnv();
  return (current.NEXT_PUBLIC_APP_URL ?? current.BETTER_AUTH_URL).replace(/\/+$/, '');
}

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
  // A Vercel production deployment never links to localhost or a vercel.app host (F-70).
  const siblingOptions = { nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV };
  return {
    portal: resolveAppOrigin('portal', current.NEXT_PUBLIC_PORTAL_URL, siblingOptions),
    crm: resolveAppOrigin('crm', current.NEXT_PUBLIC_CRM_URL, siblingOptions),
    wms: resolveAppOrigin('wms', current.NEXT_PUBLIC_WMS_URL, siblingOptions),
    projects: resolveAppOrigin('projects', current.NEXT_PUBLIC_PROJECTS_URL, siblingOptions),
    pulse: resolveAppOrigin('pulse', current.NEXT_PUBLIC_PULSE_URL, siblingOptions),
    ledger: resolveAppOrigin('ledger', current.NEXT_PUBLIC_LEDGER_URL, siblingOptions),
    crew: appUrl(),
  };
}

/** Personal dev servers run on 3800 (the main one) to 3820. */
export const DEV_PORT_FIRST = 3800;
export const DEV_PORT_LAST = 3820;

/** All origins allowed to perform mutating requests (own URL + sibling apps + extras). */
export function trustedOrigins(): string[] {
  const current = getEnv();
  const origins = new Set<string>([new URL(current.BETTER_AUTH_URL).origin]);
  if (current.NEXT_PUBLIC_APP_URL) origins.add(new URL(current.NEXT_PUBLIC_APP_URL).origin);
  for (const sibling of [
    current.NEXT_PUBLIC_PORTAL_URL,
    current.NEXT_PUBLIC_CRM_URL,
    current.NEXT_PUBLIC_WMS_URL,
    current.NEXT_PUBLIC_PROJECTS_URL,
    current.NEXT_PUBLIC_PULSE_URL,
    current.NEXT_PUBLIC_LEDGER_URL,
  ]) {
    if (sibling) origins.add(new URL(sibling).origin);
  }
  for (const origin of current.TRUSTED_ORIGINS) {
    try {
      origins.add(new URL(origin).origin);
    } catch {
      throw new Error(`TRUSTED_ORIGINS contains an invalid URL: ${origin}`);
    }
  }
  if (current.NODE_ENV !== 'production') {
    for (let port = DEV_PORT_FIRST; port <= DEV_PORT_LAST; port += 1) {
      origins.add(`http://localhost:${port}`);
      origins.add(`http://127.0.0.1:${port}`);
    }
  }
  return [...origins];
}
