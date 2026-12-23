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
  setupMatrixOwner,
  deleteMatrixOrg,
  matrixDatabaseReady,
  matrixPool,
  provisionWarehouse,
  type MatrixOrg,
} from './fixtures';
import {
  KNOWN_FAILURES,
  knownFailureMatches,
  knownFailureSurfaces,
  type KnownFailure,
} from './known-failures';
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
  /** Words after the app in the suite's name, for a run that is not the whole matrix (`./cut`). */
  readonly label?: string;
  /**
   * Default true: the reads go to the app's files in `CONFIG_MATRIX_RESULTS_DIR`. A cut sets false,
   * so it never replaces the evidence of the whole matrix; its one line in the test log stays.
   */
  readonly evidence?: boolean;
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

/** A known failure that no longer happens on one of its surfaces, and why. */
export interface StaleKnownFailure {
  readonly entry: KnownFailure;
  readonly surface: string;
  /** The cases the entry applies to on that surface. */
  readonly cases: number;
  /** `passes`: every one of those cases is answered correctly now. `no_cases`: there are none. */
  readonly reason: 'passes' | 'no_cases';
}

/**
 * Known failures that no longer happen, per surface the entry names. A surface is stale when every
 * case the entry applies to there (same app, surface and expected answer, `when` true) was answered
 * correctly, or when there is no such case at all: no check reads that surface any more, it was
 * renamed, or the entry's condition never holds. Pure, so it is unit tested.
 */
export function staleKnownFailures(
  app: MatrixApp,
  results: readonly MatrixResult[],
  known: readonly KnownFailure[],
): readonly StaleKnownFailure[] {
  const stale: StaleKnownFailure[] = [];
  for (const entry of known) {
    if (entry.app !== app) continue;
    for (const surface of knownFailureSurfaces(entry)) {
      let applicable = 0;
      let matched = 0;
      for (const result of results) {
        if (result.surface !== surface || !entry.expected.includes(result.expected)) continue;
        if (entry.when && !entry.when(result.states, result.surface)) continue;
        applicable += 1;
        if (result.knownFailure === entry.id) matched += 1;
      }
      if (applicable === 0) stale.push({ entry, surface, cases: 0, reason: 'no_cases' });
      else if (matched === 0) stale.push({ entry, surface, cases: applicable, reason: 'passes' });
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

  const name = suite.label ? `${suite.app} (${suite.label})` : suite.app;
  const resultsEnv =
    suite.evidence === false ? { ...process.env, CONFIG_MATRIX_RESULTS_DIR: '' } : process.env;

  t.describe.skipIf(!ready)(`configuration matrix: ${name}`, () => {
    t.beforeAll(async () => {
      // Each app's vitest config opens every module; the matrix runs with the gate on (CM-5).
      t.vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      clearEntitlementsCache();
      org = await createMatrixOrg(pool, suite.app);
      if (suite.warehouse) org = await provisionWarehouse(pool, org);
      await setupMatrixOwner(pool, org);
      await suite.setup?.(org);
    }, 120_000);

    t.afterAll(async () => {
      t.vi.unstubAllEnvs();
      clearEntitlementsCache();
      try {
        await writeResults(suite.app, results, Date.now() - started, resultsEnv);
      } finally {
        try {
          if (org) await deleteMatrixOrg(pool, org);
        } finally {
          await pool.end();
        }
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
            .map((item) =>
              item.reason === 'no_cases'
                ? `${item.entry.id} on ${item.surface} (no case it applies to: no check reads that surface, or its condition never holds; ${item.entry.fix})`
                : `${item.entry.id} on ${item.surface} (${item.cases} cases now pass, ${item.entry.fix})`,
            )
            .join('\n  ')}`,
        );
    });
  });
}
