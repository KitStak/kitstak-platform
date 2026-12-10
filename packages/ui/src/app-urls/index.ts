/**
 * Where each KitStak app lives, for the app switcher and every cross-app link (fix list F-70).
 *
 * A `NEXT_PUBLIC_*_URL` variable wins. With no variable (or a blank or broken one), a production
 * build points at the real domains and only `next dev` or a test points at the local dev ports, so a
 * deploy with a missing variable can never send someone to http://localhost. On a Vercel production
 * deployment a value that points at localhost or a `*.vercel.app` host is replaced by the real domain
 * too: those hosts do not share the production sign in cookie (`.kitstak.app`).
 */

export type AppOriginId = 'portal' | 'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger';

export type AppOrigins = Readonly<Record<AppOriginId, string>>;

/** Production app origins (the platform's custom domains, docs/DEPLOYMENT.md). */
export const PRODUCTION_APP_ORIGINS: AppOrigins = {
  portal: 'https://kitstak.app',
  crm: 'https://crm.kitstak.app',
  wms: 'https://wms.kitstak.app',
  projects: 'https://projects.kitstak.app',
  pulse: 'https://pulse.kitstak.app',
  crew: 'https://crew.kitstak.app',
  ledger: 'https://ledger.kitstak.app',
};

/** The local dev ports (docs/billing/DEV.md). Used only outside a production build. */
export const LOCAL_DEV_APP_ORIGINS: AppOrigins = {
  portal: 'http://localhost:3300',
  crm: 'http://localhost:3100',
  wms: 'http://localhost:3000',
  projects: 'http://localhost:3400',
  pulse: 'http://localhost:3500',
  crew: 'http://localhost:3800',
  ledger: 'http://localhost:3700',
};

export interface AppOriginOptions {
  /** `process.env.NODE_ENV` of the build. 'production' falls back to the real domains. */
  readonly nodeEnv?: string | undefined;
  /** `VERCEL_ENV` (server) or `NEXT_PUBLIC_VERCEL_ENV` (browser). 'production' also refuses dev and preview hosts. */
  readonly vercelEnv?: string | undefined;
}

/** An origin from an env value: trimmed, no trailing slash. Blank or not a web address gives null. */
function cleanOrigin(value: string | undefined | null): string | null {
  const trimmed = value?.trim().replace(/\/+$/, '') ?? '';
  return /^https?:\/\/[^\s/]+/.test(trimmed) ? trimmed : null;
}

/** A host that never serves the live apps: a loopback address or a Vercel deployment host. */
function isNonProductionHost(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return true;
  }
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.vercel.app')
  );
}

/** The origin an app falls back to with no variable: the real domain in a production build, the dev port otherwise. */
export function defaultAppOrigin(
  id: AppOriginId,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string {
  return nodeEnv === 'production' ? PRODUCTION_APP_ORIGINS[id] : LOCAL_DEV_APP_ORIGINS[id];
}

/** One app's origin from its variable, following the rules at the top of this file. */
export function resolveAppOrigin(
  id: AppOriginId,
  value: string | undefined | null,
  options: AppOriginOptions = {},
): string {
  const clean = cleanOrigin(value);
  if (clean === null) return defaultAppOrigin(id, options.nodeEnv);
  if (options.vercelEnv === 'production' && isNonProductionHost(clean)) return PRODUCTION_APP_ORIGINS[id];
  return clean;
}

/** Every app's origin from the `NEXT_PUBLIC_*_URL` values. Any of them may be missing. */
export function resolveAppOrigins(
  env: Partial<Record<AppOriginId, string | undefined | null>>,
  options: AppOriginOptions = {},
): AppOrigins {
  return {
    portal: resolveAppOrigin('portal', env.portal, options),
    crm: resolveAppOrigin('crm', env.crm, options),
    wms: resolveAppOrigin('wms', env.wms, options),
    projects: resolveAppOrigin('projects', env.projects, options),
    pulse: resolveAppOrigin('pulse', env.pulse, options),
    crew: resolveAppOrigin('crew', env.crew, options),
    ledger: resolveAppOrigin('ledger', env.ledger, options),
  };
}

/**
 * This build's options: NODE_ENV, and the Vercel environment Vercel exposes to Next builds
 * (`NEXT_PUBLIC_VERCEL_ENV`). Only build-time values, so the server and the browser always agree
 * and a link never changes during hydration.
 */
export function buildAppOriginOptions(): AppOriginOptions {
  return {
    nodeEnv: process.env.NODE_ENV,
    vercelEnv: process.env.NEXT_PUBLIC_VERCEL_ENV,
  };
}

/**
 * The app origins from this build's variables. Each variable is named in full so Next puts its value
 * into the browser bundle. Safe to call in a client component and on the server.
 */
export function appOriginsFromEnv(): AppOrigins {
  return resolveAppOrigins(
    {
      portal: process.env.NEXT_PUBLIC_PORTAL_URL,
      crm: process.env.NEXT_PUBLIC_CRM_URL,
      wms: process.env.NEXT_PUBLIC_WMS_URL,
      projects: process.env.NEXT_PUBLIC_PROJECTS_URL,
      pulse: process.env.NEXT_PUBLIC_PULSE_URL,
      crew: process.env.NEXT_PUBLIC_CREW_URL,
      ledger: process.env.NEXT_PUBLIC_LEDGER_URL,
    },
    buildAppOriginOptions(),
  );
}
