import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODULES } from '@kitstak/entitlements';
import { compareReaders } from '../src/reader-comparison';

const { CONFIG_MATRIX_RESULTS_DIR: legacy, GITHUB_SHA: revision } = process.env;
if (!legacy || !revision) throw new Error('Expected CONFIG_MATRIX_RESULTS_DIR and GITHUB_SHA');
for (const app of [...MODULES, 'portal'] as const) {
  const load = (dir: string) => JSON.parse(readFileSync(join(dir, app + '.json'), 'utf8'));
  const counts = compareReaders(app, revision, load(legacy), load(join(legacy, '..', 'config-matrix-core')));
  console.log(
    app,
    counts.configurations,
    'plans,',
    counts.reads,
    'identical results,',
    counts.pass,
    'passed,',
    counts.notApplicable,
    'not applicable,',
    counts.knownFailure,
    'known failures',
  );
}
