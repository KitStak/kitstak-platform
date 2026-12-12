/**
 * Zod-validated server environment (portal pattern). Validation is lazy (first property access)
 * so tooling that only imports the module graph does not crash; real use fails fast listing
 * every invalid variable.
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

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'DATABASE_URL must be a postgres:// URL'),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.url('BETTER_AUTH_URL must be an absolute URL'),
  NEXT_PUBLIC_APP_URL: z.url().optional(),
  TRUSTED_ORIGINS: commaList,
  NEXT_PUBLIC_PORTAL_URL: z.url().default(defaultAppOrigin('portal')),
  NEXT_PUBLIC_CRM_URL: z.url().default(defaultAppOrigin('crm')),
  NEXT_PUBLIC_WMS_URL: z.url().default(defaultAppOrigin('wms')),
  NEXT_PUBLIC_PROJECTS_URL: z.url().default(defaultAppOrigin('projects')),
  NEXT_PUBLIC_CREW_URL: z.url().default(defaultAppOrigin('crew')),
  NEXT_PUBLIC_LEDGER_URL: z.url().default(defaultAppOrigin('ledger')),
  AUTH_COOKIE_DOMAIN: z
    .string()
    .regex(
      /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
      'AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.app (no scheme, no port)',
    )
    .optional(),
  TRUST_PROXY: z.string().optional(),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: z.string().min(16).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(5),
  /**
   * `1` turns the database guard on: every query runs as the plain role `pulse_app` with the
   * workspace set, so row level security applies to the app (CONTRACTS section 12, rule 13).
   * Off when unset. Needs migrations 0009 and 0012. `GET /api/health` with the health token shows
   * `guard: { on, active, ready, reason }`. If the login cannot use the role, the app keeps
   * running as the login role and logs a loud error (see `src/server/db.ts`).
   * Read straight from `process.env` in `src/server/db/scope.ts`; listed here so it is documented.
   */
  PULSE_DB_GUARD: z.string().optional(),
  /**
   * Optional, for the two login setup (CONTRACTS section 12, rule 13): the owner login. When set,
   * `DATABASE_URL` is a login that owns nothing and may only become `pulse_app`, and the work that
   * runs as the owner (`asSystem`, better auth, the guard off) uses this URL. Unset: one login.
   */
  PULSE_OWNER_DATABASE_URL: z
    .string()
    .refine(
      (value) => /^postgres(ql)?:\/\//.test(value),
      'PULSE_OWNER_DATABASE_URL must be a postgres:// URL',
    )
    .optional(),
  /** Optional token that unlocks the detailed `GET /api/health` answer (header `x-health-token`). Same rule as CRM. */
  HEALTH_TOKEN: z.string().min(24, 'HEALTH_TOKEN must be at least 24 characters').optional(),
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
  // A Vercel production deployment never links to localhost or a vercel.app host (F-70).
  const siblingOptions = { nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV };
  return {
    portal: resolveAppOrigin('portal', current.NEXT_PUBLIC_PORTAL_URL, siblingOptions),
    crm: resolveAppOrigin('crm', current.NEXT_PUBLIC_CRM_URL, siblingOptions),
    wms: resolveAppOrigin('wms', current.NEXT_PUBLIC_WMS_URL, siblingOptions),
    projects: resolveAppOrigin('projects', current.NEXT_PUBLIC_PROJECTS_URL, siblingOptions),
    pulse: appUrl(),
    crew: resolveAppOrigin('crew', current.NEXT_PUBLIC_CREW_URL, siblingOptions),
    ledger: resolveAppOrigin('ledger', current.NEXT_PUBLIC_LEDGER_URL, siblingOptions),
  };
}

/** KitStak Crew's origin (docs/crew/SPEC.md 8.7): deep links into Crew. */
export function crewUrl(): string {
  return getEnv().NEXT_PUBLIC_CREW_URL.replace(/\/+$/, '');
}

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
    current.NEXT_PUBLIC_CREW_URL,
    current.NEXT_PUBLIC_LEDGER_URL,
  ]) {
    origins.add(new URL(sibling).origin);
  }
  for (const origin of current.TRUSTED_ORIGINS) {
    try {
      origins.add(new URL(origin).origin);
    } catch {
      throw new Error(`TRUSTED_ORIGINS contains an invalid URL: ${origin}`);
    }
  }
  // Local development: teammates run extra dev servers on 3500-3520 (NEXT_DIST_DIR=.next/<name>).
  if (current.NODE_ENV !== 'production') {
    for (let port = 3500; port <= 3520; port += 1) {
      origins.add(`http://localhost:${port}`);
      origins.add(`http://127.0.0.1:${port}`);
    }
  }
  return [...origins];
}
