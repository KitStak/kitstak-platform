/**
 * The server environment every KitStak app validates (T-13): the variables they all read, and the
 * loader, the lazy read-only view and the origin helpers built on them. Each app's `server/env.ts`
 * lists its own variables next to these and binds the result with `createServerEnv`.
 *
 * Validation is lazy (first property access) so tooling that only imports the module graph does
 * not crash; real use fails fast listing every invalid variable.
 *
 * This module does not import `server-only`, so CLI scripts (migrations, seed) can use it. It must
 * still never be imported from client code.
 */
import { z } from 'zod';
import { defaultAppOrigin, resolveAppOrigin, type AppOriginId } from '@kitstak/ui/app-urls';
import { siblingHandoffOrigin, withVercelPreviewOrigins } from './vercel-preview';

/** A comma separated list: entries trimmed, empty ones dropped, unset is an empty list. */
export const commaList = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

/** A `postgres://` or `postgresql://` URL. `name` is the variable, for the message. */
export const postgresUrl = (name: string) =>
  z.string().refine((value) => /^postgres(ql)?:\/\//.test(value), `${name} must be a postgres:// URL`);

/**
 * The variables the apps share, one definition each. An app puts them in its own `z.object` in the
 * order it wants them checked: the order of the refusal list follows the order of the object.
 */
export const envFields = {
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  databaseUrl: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((value) => /^postgres(ql)?:\/\//.test(value), 'DATABASE_URL must be a postgres:// URL'),
  betterAuthSecret: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  betterAuthUrl: z.url('BETTER_AUTH_URL must be an absolute URL'),
  appUrl: z.url().optional(),
  trustedOrigins: commaList,
  /** A sibling app's origin. Unset: its production address in production, its local one elsewhere. */
  siblingUrl: (id: AppOriginId) => z.url().default(defaultAppOrigin(id)),
  /**
   * Cookie domain for sign in across subdomains. Leave unset in dev: localhost ports already share
   * host only cookies. `example` is the domain the refusal names (the apps differ, see the callers).
   */
  authCookieDomain: (example: string) =>
    z
      .string()
      .regex(
        /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i,
        `AUTH_COOKIE_DOMAIN must be a bare cookie domain like ${example} (no scheme, no port)`,
      )
      .optional(),
  /**
   * Client IP trust for Better Auth's shared rate limiter: unset or `0` is the Better Auth default,
   * `1` trusts the fronting proxy, anything else is a comma list of trusted proxy IPs or CIDRs.
   */
  trustProxy: z.string().optional(),
  /** Bearer token for scheduled routes (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). */
  cronSecret: z.string().min(16).optional(),
  /** Optional token that unlocks the detailed health answer. */
  healthToken: z.string().min(24, 'HEALTH_TOKEN must be at least 24 characters').optional(),
  dbPoolMax: (fallback: number) => z.coerce.number().int().min(1).max(200).default(fallback),
} as const;

/** What the loader and the helpers read. Every app's schema has at least these. */
export interface BaseServerEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  BETTER_AUTH_URL: string;
  NEXT_PUBLIC_APP_URL?: string | undefined;
  TRUSTED_ORIGINS: string[];
}

export interface ServerEnvOptions<Env> {
  /** Runs on the raw source before the Vercel preview rewrite (CRM: the Supabase integration names). */
  readonly prepare?: (source: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  /** `true`: `Object.keys(env)` and spreading list the set variables (CRM). Default: they list nothing. */
  readonly enumerable?: boolean;
  /** Sibling origins that may make mutating requests, in order. Default: none (Portal, CRM). */
  readonly siblingOrigins?: (env: Env) => readonly string[];
  /** Outside production, `localhost` and `127.0.0.1` on these ports (first to last) are trusted too. */
  readonly devPorts?: readonly [first: number, last: number];
}

export interface ServerEnvBinding<Env> {
  /**
   * Parse and validate a source. Throws one readable error listing every invalid variable. On a
   * Vercel preview the sign in addresses are the preview's own (`withVercelPreviewOrigins`).
   */
  loadEnv(source?: NodeJS.ProcessEnv): Env;
  /** `process.env`, validated once and kept. */
  getEnv(): Env;
  /** Lazily validated, read-only view of the server environment. */
  readonly env: Readonly<Env>;
  isProduction(): boolean;
  /** This app's public origin, with no trailing slash. */
  appUrl(): string;
  /** All origins allowed to perform mutating requests. */
  trustedOrigins(): string[];
}

export function createServerEnv<Schema extends z.ZodType<BaseServerEnv>>(
  schema: Schema,
  options: ServerEnvOptions<z.output<Schema>> = {},
): ServerEnvBinding<z.output<Schema>> {
  type Env = z.output<Schema>;
  let cached: Env | undefined;

  function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const prepared = options.prepare ? options.prepare(source) : source;
    const result = schema.safeParse(withVercelPreviewOrigins(prepared));
    if (!result.success) {
      const issues = result.error.issues
        .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n');
      throw new Error(`Invalid server environment configuration:\n${issues}`);
    }
    return result.data;
  }

  function getEnv(): Env {
    cached ??= loadEnv();
    return cached;
  }

  const env: Readonly<Env> = new Proxy({} as Env, {
    get(_target, property: string | symbol) {
      return getEnv()[property as keyof Env];
    },
    has(_target, property: string | symbol) {
      return property in getEnv();
    },
    ...(options.enumerable
      ? {
          ownKeys() {
            return Reflect.ownKeys(getEnv());
          },
          getOwnPropertyDescriptor(_target: Env, property: string | symbol) {
            const value = getEnv()[property as keyof Env];
            return value === undefined ? undefined : { value, enumerable: true, configurable: true };
          },
        }
      : {}),
    set() {
      throw new Error('env is read-only');
    },
  });

  function appUrl(): string {
    const current = getEnv();
    return (current.NEXT_PUBLIC_APP_URL ?? current.BETTER_AUTH_URL).replace(/\/+$/, '');
  }

  function trustedOrigins(): string[] {
    const current = getEnv();
    const origins = new Set<string>([new URL(current.BETTER_AUTH_URL).origin]);
    if (current.NEXT_PUBLIC_APP_URL) origins.add(new URL(current.NEXT_PUBLIC_APP_URL).origin);
    for (const sibling of options.siblingOrigins?.(current) ?? []) {
      origins.add(new URL(sibling).origin);
    }
    for (const origin of current.TRUSTED_ORIGINS) {
      try {
        origins.add(new URL(origin).origin);
      } catch {
        throw new Error(`TRUSTED_ORIGINS contains an invalid URL: ${origin}`);
      }
    }
    if (options.devPorts && current.NODE_ENV !== 'production') {
      const [first, last] = options.devPorts;
      for (let port = first; port <= last; port += 1) {
        origins.add(`http://localhost:${port}`);
        origins.add(`http://127.0.0.1:${port}`);
      }
    }
    return [...origins];
  }

  return {
    loadEnv,
    getEnv,
    env,
    isProduction: () => getEnv().NODE_ENV === 'production',
    appUrl,
    trustedOrigins,
  };
}

export interface SiblingAppUrlOptions {
  /**
   * Set to the app itself when its links to siblings may carry private record IDs (Projects): on
   * a Vercel preview they then go to the preview of the same branch, never to a public host.
   */
  readonly handoffFrom?: Parameters<typeof siblingHandoffOrigin>[0];
  /** Read for `NODE_ENV`, `VERCEL_ENV` and the preview addresses. Default: `process.env`. */
  readonly source?: NodeJS.ProcessEnv;
}

/**
 * Absolute URLs of every KitStak app (app switcher, deep links), in the key order of `urls`.
 * `urls[self]` is this app's own address and is kept as given; the others are the configured
 * sibling addresses. A Vercel production deployment never links to localhost or a vercel.app host
 * (F-70).
 */
export function siblingAppUrls(
  self: AppOriginId,
  urls: Readonly<Record<AppOriginId, string>>,
  options: SiblingAppUrlOptions = {},
): Record<AppOriginId, string> {
  const source = options.source ?? process.env;
  const siblingOptions = { nodeEnv: source.NODE_ENV, vercelEnv: source.VERCEL_ENV };
  const resolved = {} as Record<AppOriginId, string>;
  for (const id of Object.keys(urls) as AppOriginId[]) {
    if (id === self) {
      resolved[id] = urls[id];
      continue;
    }
    const origin = resolveAppOrigin(id, urls[id], siblingOptions);
    resolved[id] = options.handoffFrom
      ? siblingHandoffOrigin(options.handoffFrom, id, origin, source)
      : origin;
  }
  return resolved;
}
