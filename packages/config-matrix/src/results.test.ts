import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { RELEASE_SET } from './configurations';
import { writeResults, type MatrixResult } from './results';

it('records failures and skips separately in JUnit without copying response data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'matrix-'));
  try {
    const statuses = ['pass', 'not_applicable', 'known_failure', 'fail'] as const;
    const rows = statuses.map((status, i): MatrixResult => ({
      app: 'portal',
      configuration: RELEASE_SET[i]!.id,
      kind: 'app_set',
      states: RELEASE_SET[i]!.states,
      surface: 'tiles & "labels"',
      actual: 'observed-value',
      expected: 'on',
      status,
      knownFailure: status === 'known_failure' ? 'AF-<1>' : null,
      fix: null,
    }));
    await writeResults('portal', rows, 1, { CONFIG_MATRIX_RESULTS_DIR: dir });
    const report = await readFile(join(dir, 'portal.xml'), 'utf8');
    expect(report).toContain('tests="4" failures="1" skipped="2"');
    expect(report).toContain('tiles &amp; &quot;labels&quot;');
    expect(report).toContain('AF-&lt;1&gt;');
    expect(report.match(/<testcase /g)).toHaveLength(4);
    expect(report.match(/<skipped /g)).toHaveLength(2);
    expect(report.match(/<failure /g)).toHaveLength(1);
    expect(report).not.toContain('observed-value');
    expect(JSON.parse(await readFile(join(dir, 'portal.json'), 'utf8')).results).toEqual(rows);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('labels each app independently during a partial reader rollout', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'matrix-'));
  try {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,wms');
    for (const app of ['portal', 'wms', 'pulse'] as const) {
      await writeResults(app, [], 1, { CONFIG_MATRIX_RESULTS_DIR: dir });
      const report = await readFile(join(dir, app + '.xml'), 'utf8');
      expect(report).toContain('name="' + app + (app === 'pulse' ? '.legacy' : '.core') + '"');
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
