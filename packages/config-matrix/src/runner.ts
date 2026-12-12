/**
 * The matrix runner for Vitest (CONFIGURATION_MATRIX.md section 5.2, server layer). An app's test
 * names the surfaces it can answer for (its gate, its API, its switcher, its sibling gates) and how
 * to read each one; the runner puts one throwaway organization through every configuration, reads
 * every surface, compares it with the oracle and with the known failures, and writes the results.
 *
 * Usage, in an app's `*.matrix.test.ts`:
 *
 *   import * as vitest from 'vitest';
 *   await describeMatrix(vitest, { app: 'projects', checks: [...] });
 *
 * The Vitest functions are passed in rather than imported, so the runner always uses the instance
 * that runs the file.
 */
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { RELEASE_SET, type Configuration, type MatrixApp, type StateVector } from './configurations';
import {
  applyStates,
  createMatrixOrg,
  deleteMatrixOrg,
  matrixDatabaseReady,
  matrixPool,
  provisionWarehouse,
  type MatrixOrg,
} from './fixtures';
import { KNOWN_FAILURES, knownFailureMatches, type KnownFailure } from './known-failures';
import { NOT_APPLICABLE } from './oracle';
import { writeResults, type MatrixResult } from './results';

export interface MatrixCheck {
  /** `gate`, `page`, `api.read`, `api.write`, `switcher`, `cap:<capability id>`, `launcher`, `search`. */
  readonly surface: string;
  readonly expected: (states: StateVector) => string;
  readonly actual: (org: MatrixOrg, states: StateVector) => Promise<string>;
}

export interface MatrixSuite {
  readonly app: MatrixApp;
  readonly checks: readonly MatrixCheck[];
  /** Default: the 98 configurations of the release set. */
  readonly configurations?: readonly Configuration[];
  /** Give the organization an active warehouse schema, for sibling gates that read WMS. */
  readonly warehouse?: boolean;
  /** Runs once after the organization is made (for example to make app rows the gates probe). */
  readonly setup?: (org: MatrixOrg) => Promise<void>;
  /** Runs before each configuration's reads, after its rows are written (reset app caches here). */
  readonly beforeEach?: (org: MatrixOrg, states: StateVector) => void | Promise<void>;
  /** Default: the entries of `KNOWN_FAILURES` for this app. */
  readonly knownFailures?: readonly KnownFailure[];
}

/** The part of the Vitest API the runner uses. */
export interface VitestApi {
  readonly describe: {
    (name: string, fn: () => void): void;
    skipIf(condition: boolean): (name: string, fn: () => void) => void;
  };
  readonly it: (name: string, fn: () => Promise<void> | void, timeout?: number) => void;
  readonly beforeAll: (fn: () => Promise<void> | void, timeout?: number) => void;
  readonly afterAll: (fn: () => Promise<void> | void, timeout?: number) => void;
  readonly vi: { stubEnv(name: string, value: string): unknown; unstubAllEnvs(): unknown };
}

/** The outcome of one read, after the known failures are applied. */
export type MatrixStatus = 'pass' | 'known_failure' | 'fail' | 'not_applicable';

/**
 * Compares one read with its expected answer and the known failures. Pure, so it is unit tested.
 * A read whose expected answer is `n/a` is not compared.
 */
export function classify(
  app: MatrixApp,
  surface: string,
  expected: string,
  actual: string,
  states: StateVector,
  known: readonly KnownFailure[],
): { status: MatrixStatus; knownFailure: KnownFailure | null } {
  if (expected === NOT_APPLICABLE) return { status: 'not_applicable', knownFailure: null };
  if (expected === actual) return { status: 'pass', knownFailure: null };
  const entry = known.find((candidate) =>
    knownFailureMatches(candidate, app, surface, expected, actual, states),
  );
  return entry ? { status: 'known_failure', knownFailure: entry } : { status: 'fail', knownFailure: null };
}

/**
 * Known failures that no longer happen: every case they apply to (same app, surface and expected
 * answer, `when` true) was answered correctly. Pure, so it is unit tested.
 */
export function staleKnownFailures(
  app: MatrixApp,
  results: readonly MatrixResult[],
  known: readonly KnownFailure[],
): readonly { entry: KnownFailure; surface: string; cases: number }[] {
  const stale: { entry: KnownFailure; surface: string; cases: number }[] = [];
  for (const entry of known) {
    if (entry.app !== app) continue;
    const bySurface = new Map<string, { applicable: number; matched: number }>();
    for (const result of results) {
      const surfaceMatches =
        typeof entry.surface === 'string'
          ? entry.surface === result.surface
          : entry.surface.test(result.surface);
      if (!surfaceMatches || !entry.expected.includes(result.expected)) continue;
      if (entry.when && !entry.when(result.states, result.surface)) continue;
      const counts = bySurface.get(result.surface) ?? { applicable: 0, matched: 0 };
      counts.applicable += 1;
      if (result.knownFailure === entry.id) counts.matched += 1;
      bySurface.set(result.surface, counts);
    }
    for (const [surface, counts] of bySurface) {
      if (counts.applicable > 0 && counts.matched === 0)
        stale.push({ entry, surface, cases: counts.applicable });
    }
  }
  return stale;
}

/** A read that threw is an answer too: the error's first line. */
async function read(check: MatrixCheck, org: MatrixOrg, states: StateVector): Promise<string> {
  try {
    return await check.actual(org, states);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `threw: ${message.split('\n')[0]}`;
  }
}

/** Declares the matrix suite for one app. Await it at the top of the test file. */
export async function describeMatrix(t: VitestApi, suite: MatrixSuite): Promise<void> {
  const pool = matrixPool();
  const ready = await matrixDatabaseReady(pool);
  if (!ready) await pool.end();
  const configurations = suite.configurations ?? RELEASE_SET;
  const known = suite.knownFailures ?? KNOWN_FAILURES.filter((entry) => entry.app === suite.app);
  const results: MatrixResult[] = [];
  let org: MatrixOrg | null = null;
  const started = Date.now();

  t.describe.skipIf(!ready)(`configuration matrix: ${suite.app}`, () => {
    t.beforeAll(async () => {
      // Each app's vitest config opens every module; the matrix runs with the gate on (CM-5).
      t.vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      clearEntitlementsCache();
      let made = await createMatrixOrg(pool, suite.app);
      if (suite.warehouse) made = await provisionWarehouse(pool, made);
      org = made;
      await suite.setup?.(made);
    }, 120_000);

    t.afterAll(async () => {
      t.vi.unstubAllEnvs();
      clearEntitlementsCache();
      try {
        await writeResults(suite.app, results, Date.now() - started);
      } finally {
        if (org) await deleteMatrixOrg(pool, org).catch((error: unknown) => console.error(error));
        await pool.end();
      }
    }, 120_000);

    for (const configuration of configurations) {
      t.it(
        `${configuration.id} (${configuration.label})`,
        async () => {
          if (!org) throw new Error('The matrix organization was not made.');
          t.vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
          await applyStates(pool, org.orgId, configuration.states);
          await suite.beforeEach?.(org, configuration.states);
          const wrong: string[] = [];
          for (const check of suite.checks) {
            const expected = check.expected(configuration.states);
            const actual =
              expected === NOT_APPLICABLE ? NOT_APPLICABLE : await read(check, org, configuration.states);
            const { status, knownFailure } = classify(
              suite.app,
              check.surface,
              expected,
              actual,
              configuration.states,
              known,
            );
            results.push({
              configuration: configuration.id,
              kind: configuration.kind,
              states: configuration.states,
              app: suite.app,
              surface: check.surface,
              expected,
              actual,
              status,
              knownFailure: knownFailure?.id ?? null,
              fix: knownFailure?.fix ?? null,
            });
            if (status === 'fail') wrong.push(`${check.surface}: expected ${expected}, got ${actual}`);
          }
          if (wrong.length > 0)
            throw new Error(
              `${configuration.id} (${configuration.label}) in ${suite.app}:\n  ${wrong.join('\n  ')}`,
            );
        },
        60_000,
      );
    }

    t.it('every known failure listed for this app still happens', () => {
      const stale = staleKnownFailures(suite.app, results, known);
      if (stale.length > 0)
        throw new Error(
          `These known failures no longer happen. Remove them from KNOWN_FAILURES in @kitstak/config-matrix:\n  ${stale
            .map((item) => `${item.entry.id} on ${item.surface} (${item.cases} cases, ${item.entry.fix})`)
            .join('\n  ')}`,
        );
    });
  });
}
