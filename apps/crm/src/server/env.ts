/**
 * Zod-validated server environment.
 *
 * Import `env` from here instead of reading `process.env` directly. Validation is
 * lazy (first property access) so that tooling which merely imports a module graph
 * (type generation, lint) does not crash, but any real use fails fast with a clear
 * message listing every invalid variable.
 *
 * This module deliberately does not import `server-only` so that CLI scripts
 * (migrations, seed) can use it; it must still never be imported from client code.
 */
import { z } from 'zod';
import { withVercelPreviewOrigins } from '@kitstak/auth/vercel-preview';
import { defaultAppOrigin } from '@kitstak/ui/app-urls';

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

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
  /**
   * Optional session-capable connection for LISTEN/NOTIFY and migrations, for hosts where
   * `DATABASE_URL` goes through a transaction-mode pooler. Falls back to `DATABASE_URL`.
   */
  DATABASE_URL_UNPOOLED: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'DATABASE_URL_UNPOOLED must be a postgres:// URL')
    .optional(),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  /**
   * Dedicated KDF input for webhook-secret encryption (auth review 2026-11-11, M6).
   * BETTER_AUTH_SECRET is shared across every KitStak app, so deriving the webhook key
   * from it means any app's env compromise discloses CRM webhook secrets — and rotating
   * it bricks decryption. Set this to decouple; unset falls back to the legacy
   * BETTER_AUTH_SECRET derivation with a server-side deprecation warning.
   */
  WEBHOOK_KDF_SECRET: z.string().min(32, 'WEBHOOK_KDF_SECRET must be at least 32 characters').optional(),
  /**
   * The value WEBHOOK_KDF_SECRET had before a rotation (F-118). Decryption tries the current
   * key first, then this one; encryption always uses the current key. Set it while
   * `deploy/rekey-secrets.mjs --crm` re-encrypts the stored secrets, then remove it
   * (docs/DEPLOYMENT.md, "Rotating WEBHOOK_KDF_SECRET and INTEGRATION_KEY").
   */
  WEBHOOK_KDF_SECRET_PREVIOUS: z
    .string()
    .min(32, 'WEBHOOK_KDF_SECRET_PREVIOUS must be at least 32 characters')
    .optional(),
  BETTER_AUTH_URL: z.url('BETTER_AUTH_URL must be an absolute URL'),
  NEXT_PUBLIC_APP_URL: z.url().optional(),
  /** KitStak Projects origin (deep links, app switcher). */
  NEXT_PUBLIC_PROJECTS_URL: z.url().default(defaultAppOrigin('projects')),
  /** KitStak Pulse origin (app switcher, Profit tab deep links). */
  NEXT_PUBLIC_PULSE_URL: z.url().default(defaultAppOrigin('pulse')),
  /** KitStak Crew origin (app switcher). */
  NEXT_PUBLIC_CREW_URL: z.url().default(defaultAppOrigin('crew')),
  /** KitStak Ledger origin (app switcher, Money tab and balance links; docs/ledger/SPEC.md 9.6). */
  NEXT_PUBLIC_LEDGER_URL: z.url().default(defaultAppOrigin('ledger')),
  TRUSTED_ORIGINS: commaList,
  /**
   * Cookie Domain for cross-subdomain SSO (`.kitstak.io` in prod). Leave unset in dev —
   * localhost ports already share host-only `kitstak.*` cookies (BLUEPRINT.md §1.2).
   */
  AUTH_COOKIE_DOMAIN: z
    .string()
    .regex(
      /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
      'AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.io (no scheme, no port)',
    )
    .optional(),
  /**
   * Client-IP trust for Better Auth's shared DB rate limiter (round-2 NEW-3; same
   * contract as WMS): unset/'0' → Better Auth defaults (Vercel-safe), '1' → the fronting
   * proxy overwrites x-forwarded-for / x-real-ip, anything else → comma list of trusted
   * proxy IPs/CIDRs walked right-to-left (nginx / Cloudflare).
   */
  TRUST_PROXY: z.string().optional(),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  CRON_SECRET: z.string().min(16).optional(),
  /** Optional token that unlocks the detailed /api/v1/health payload in production. */
  HEALTH_TOKEN: z.string().min(24, 'HEALTH_TOKEN must be at least 24 characters').optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  UPLOAD_DIR: z.string().default('.data/uploads'),
  /** Vercel Blob credentials. When either is set, uploads go to Blob instead of local disk. */
  BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  BLOB_STORE_ID: z.string().min(1).optional(),
  /**
   * Supabase Storage credentials (server only). When both are set, uploads go to the private
   * `crm-files` bucket. This is the preferred store: data and files live with one provider.
   */
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(25 * 1024 * 1024),
});

export type ServerEnv = z.infer<typeof envSchema>;

/**
 * The Supabase integration for Vercel injects `sslmode=require`, which node-postgres reads as
 * full certificate verification and then rejects Supabase's private CA. Opt those URLs into
 * libpq semantics (encrypted, unverified), which is what the integration intends.
 */
function integrationUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!/[?&]sslmode=/.test(value) || /[?&]uselibpqcompat=/.test(value)) return value;
  return `${value}&uselibpqcompat=true`;
}

/**
 * Accept the variable names the Supabase integration for Vercel provides, so a linked project
 * works without copying connection strings by hand. Explicit `DATABASE_URL*` values win.
 */
function withIntegrationFallbacks(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...source,
    DATABASE_URL: source.DATABASE_URL || integrationUrl(source.POSTGRES_URL),
    DATABASE_URL_UNPOOLED: source.DATABASE_URL_UNPOOLED || integrationUrl(source.POSTGRES_URL_NON_POOLING),
  };
}

let cached: ServerEnv | undefined;

/**
 * Parse and validate `process.env`. Throws a single readable error on failure. On a Vercel preview the
 * sign in addresses are this preview's own (`withVercelPreviewOrigins`, docs/DEPLOYMENT.md).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const result = envSchema.safeParse(withVercelPreviewOrigins(withIntegrationFallbacks(source)));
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
  ownKeys() {
    return Reflect.ownKeys(getEnv());
  },
  getOwnPropertyDescriptor(_target, property: string | symbol) {
    const value = getEnv()[property as keyof ServerEnv];
    return value === undefined ? undefined : { value, enumerable: true, configurable: true };
  },
  set() {
    throw new Error('env is read-only');
  },
});

export const isProduction = (): boolean => getEnv().NODE_ENV === 'production';

/** This app's public origin (links in emails). */
export function appUrl(): string {
  const current = getEnv();
  return (current.NEXT_PUBLIC_APP_URL ?? current.BETTER_AUTH_URL).replace(/\/+$/, '');
}

/** All origins allowed to perform mutating requests (app URL + configured extras). */
export function trustedOrigins(): string[] {
  const current = getEnv();
  const origins = new Set<string>([new URL(current.BETTER_AUTH_URL).origin]);
  if (current.NEXT_PUBLIC_APP_URL) origins.add(new URL(current.NEXT_PUBLIC_APP_URL).origin);
  for (const origin of current.TRUSTED_ORIGINS) {
    try {
      origins.add(new URL(origin).origin);
    } catch {
      throw new Error(`TRUSTED_ORIGINS contains an invalid URL: ${origin}`);
    }
  }
  return [...origins];
}
