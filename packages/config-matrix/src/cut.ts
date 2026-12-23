/**
 * Cuts of the release set for the pull request jobs. The whole matrix runs nightly
 * (`pnpm test:matrix`, the `config-matrix` job); a behaviour that must hold before a merge runs a
 * cut of it in its app's own job, through the same runner and the same checks. A cut never makes a
 * configuration of its own: every row comes from `RELEASE_SET`, so the nightly reads it too.
 */
import type { Module } from '@kitstak/entitlements';
import { APP_STATES, RELEASE_SET, type AppState, type Configuration, type MatrixApp } from './configurations';
import { KNOWN_FAILURES, knownFailureSurfaces, type KnownFailure } from './known-failures';

/** The first configuration of the release set with the host and the partner in these states. */
export function pairConfiguration(
  host: Module,
  hostState: AppState,
  partner: Module,
  partnerState: AppState,
): Configuration {
  if (host === partner) throw new Error(`A pair needs two apps, got ${host} twice`);
  const found = RELEASE_SET.find(
    (configuration) =>
      configuration.states[host] === hostState && configuration.states[partner] === partnerState,
  );
  if (!found)
    throw new Error(`No configuration has ${host} at ${hostState} and ${partner} at ${partnerState}`);
  return found;
}

/**
 * The configurations that put `host` in each of `hostStates` against `partner` in every state
 * (full, view only, locked and absent): one per pair, in the order of the release set.
 */
export function partnerCut(
  host: Module,
  hostStates: readonly AppState[],
  partner: Module,
): readonly Configuration[] {
  const chosen = new Set<Configuration>();
  for (const hostState of hostStates)
    for (const partnerState of APP_STATES)
      chosen.add(pairConfiguration(host, hostState, partner, partnerState));
  return RELEASE_SET.filter((configuration) => chosen.has(configuration));
}

/** Several cuts as one, each configuration once, in the order of the release set. */
export function mergeCuts(...cuts: readonly (readonly Configuration[])[]): readonly Configuration[] {
  const chosen = new Set(cuts.flat());
  return RELEASE_SET.filter((configuration) => chosen.has(configuration));
}

/**
 * The known failures a cut of an app's surfaces runs with: the app's entries that name only
 * surfaces of the cut. An entry that also names a surface outside the cut is left out, so the wrong
 * answer it lists fails the cut rather than going stale for the surface the cut does not read.
 */
export function knownFailuresForSurfaces(
  app: MatrixApp,
  surfaces: readonly string[],
  known: readonly KnownFailure[] = KNOWN_FAILURES,
): readonly KnownFailure[] {
  return known.filter(
    (entry) =>
      entry.app === app && knownFailureSurfaces(entry).every((surface) => surfaces.includes(surface)),
  );
}

/**
 * Whether a cut can run in an app's own `pnpm test`: only when DATABASE_URL is set, the rule every
 * DB test of an app follows (root CLAUDE.md). The runner's local default database is not used here,
 * because the app under test would not read it. Without one the cut skips locally and is an error
 * in CI (`CI=true`) or with `REQUIRE_DB=1`.
 */
export function cutDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DATABASE_URL?.trim()) return true;
  if (env.CI === 'true' || env.REQUIRE_DB === '1')
    throw new Error('The configuration matrix cut needs a migrated database (DATABASE_URL) in CI.');
  return false;
}
