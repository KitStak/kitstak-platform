/**
 * The matrix's evidence (CONFIGURATION_MATRIX.md section 5.4): one JSON file per app with every
 * read (configuration x surface x expected x actual), written when `CONFIG_MATRIX_RESULTS_DIR` is
 * set. CI uploads the folder as an artifact; nothing is committed (ADR-002, CM-10).
 */
import { ROLE_APPS, usesCoreRoles } from '@kitstak/db/member-roles';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConfigurationKind, MatrixApp, StateVector } from './configurations';
import type { MatrixStatus } from './runner';

export interface MatrixResult {
  readonly configuration: string;
  readonly kind: ConfigurationKind;
  readonly states: StateVector;
  readonly app: MatrixApp;
  readonly surface: string;
  readonly expected: string;
  readonly actual: string;
  readonly status: MatrixStatus;
  readonly knownFailure: string | null;
  readonly fix: string | null;
}

export interface MatrixCounts {
  readonly configurations: number;
  readonly reads: number;
  readonly pass: number;
  readonly knownFailure: number;
  readonly fail: number;
  readonly notApplicable: number;
}

export function countResults(results: readonly MatrixResult[]): MatrixCounts {
  return {
    configurations: new Set(results.map((result) => result.configuration)).size,
    reads: results.length,
    pass: results.filter((result) => result.status === 'pass').length,
    knownFailure: results.filter((result) => result.status === 'known_failure').length,
    fail: results.filter((result) => result.status === 'fail').length,
    notApplicable: results.filter((result) => result.status === 'not_applicable').length,
  };
}

/** One line for the test log, and the JSON file when the folder is set. */
export async function writeResults(
  app: MatrixApp,
  results: readonly MatrixResult[],
  durationMs: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const counts = countResults(results);
  console.log(
    `[config-matrix] ${app}: ${counts.configurations} configurations, ${counts.reads} reads, ${counts.pass} pass, ` +
      `${counts.knownFailure} known failures, ${counts.fail} fail, ${counts.notApplicable} not applicable, ${durationMs} ms`,
  );
  const dir = env.CONFIG_MATRIX_RESULTS_DIR?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const body = {
    task: 'T-07',
    app,
    layer: 'server',
    coreReaders: ROLE_APPS.filter(usesCoreRoles),
    environment: env.CONFIG_MATRIX_ENVIRONMENT?.trim() || (env.CI === 'true' ? 'ci' : 'local'),
    revision: env.GITHUB_SHA?.trim() || null,
    durationMs,
    counts,
    results,
  };
  await writeFile(path.join(dir, `${app}.json`), `${JSON.stringify(body, null, 2)}\n`, 'utf8');
}
