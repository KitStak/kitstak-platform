/**
 * Where a demo seed is pointed, and which password it may use (fix list F-144).
 *
 * The demo seeds give every demo login one password that is a constant in this repository. That is
 * right for a local or CI database and wrong for production: on 2026-12-23 production held seeded
 * accounts that signed in with it. The seeds used to ask only `NODE_ENV === 'production'`, which is
 * unset when a seed is run from a workstation through `deploy/with-prod-db.mjs`, and two paths
 * (the WMS `ALLOW_PROD_SEED` override and the CRM `ALLOW_DEMO_SEED` build step) seeded production
 * with the constant by design.
 *
 * Every seed that writes a password now asks here:
 *  - `isProductionSeedTarget` is true for a production process (`NODE_ENV` or `VERCEL_ENV`) and
 *    for any process whose database address names the production Supabase project.
 *  - `resolveSeedPassword` gives the repository constant only to a target that is not production.
 *    Production gets the password the operator passed, and only one that is long enough and is
 *    not a repository constant. Otherwise it throws, before the caller has written anything.
 */

/** The production Supabase project. The same value as `SUPABASE_REF` in deploy/with-prod-db.mjs. */
export const PRODUCTION_SUPABASE_REF = 'uvrcwgyzbtcujcbdwjom';

/** The shortest password a seed may write to production. */
export const MIN_PRODUCTION_SEED_PASSWORD_LENGTH = 12;

/**
 * Every demo password this repository holds: the constants of the seeds, and the one the Projects
 * and Pulse READMEs, scripts and browser tests sign in with. Anyone who can read the repository
 * knows them, so production never gets one. A test checks that every seed constant is here.
 */
export const REPOSITORY_SEED_PASSWORDS: readonly string[] = [
  'KitStak!demo2026',
  'Northwind-Demo-2026!',
  'KitStak-Demo-2026!',
];

/** Every variable an app or a script reads a database address from. */
const DATABASE_URL_KEYS = [
  'DATABASE_URL',
  'DIRECT_URL',
  'DATABASE_URL_UNPOOLED',
  'POSTGRES_URL',
  'POSTGRES_URL_NON_POOLING',
] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** True for a database address of the production Supabase project (direct or through the pooler). */
export function isProductionDatabaseUrl(url: string | null | undefined): boolean {
  return (url ?? '').includes(PRODUCTION_SUPABASE_REF);
}

/** True when a seed run in this environment would write to production. */
export function isProductionSeedTarget(env: Env = process.env): boolean {
  if (env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production') return true;
  return DATABASE_URL_KEYS.some((key) => isProductionDatabaseUrl(env[key]));
}

export interface SeedPasswordInput {
  /** The password the operator passed (`SEED_PASSWORD`, `BOOTSTRAP_SEED_PASSWORD`), if any. */
  readonly given: string | null | undefined;
  /** The seed's own demo password: a constant in the repository, for local and CI databases only. */
  readonly devDefault: string;
}

/**
 * The password a seed writes. Outside production: the operator's password, else the demo constant.
 * In production: the operator's password only, and never a repository constant. Throws otherwise,
 * so call it before the seed deletes or writes anything.
 */
export function resolveSeedPassword(input: SeedPasswordInput, env: Env = process.env): string {
  const given = typeof input.given === 'string' && input.given !== '' ? input.given : null;
  if (!isProductionSeedTarget(env)) return given ?? input.devDefault;
  if (given === null) {
    throw new Error(
      'Refusing to seed production with the demo password from the repository. Pass a password of your own (SEED_PASSWORD).',
    );
  }
  if (given.length < MIN_PRODUCTION_SEED_PASSWORD_LENGTH) {
    throw new Error(
      `Refusing to seed production: the password must have ${MIN_PRODUCTION_SEED_PASSWORD_LENGTH} characters or more.`,
    );
  }
  if (given === input.devDefault || REPOSITORY_SEED_PASSWORDS.includes(given)) {
    throw new Error('Refusing to seed production: that password is a constant in the repository.');
  }
  return given;
}
