import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { JOBS, needsMcp, selectJobs, skippedJobs } from './ci-scope.mjs';

const names = (paths) => selectJobs(paths).map((job) => job.name);

test('runs the app a change is in and the packages job that reads app source', () => {
  assert.deepEqual(names(['apps/projects/src/app/page.tsx', 'apps/projects/drizzle/0019_lines.sql']), [
    'projects',
    'web',
    'packages',
  ]);
  assert.deepEqual(names(['apps/crew/src/app/page.tsx']), ['crew', 'packages']);
});

test('runs the web job for the files its claim tests read (F-164)', () => {
  assert.deepEqual(names(['apps/pulse/src/lib/a.ts']), ['pulse', 'web', 'packages']);
  assert.deepEqual(names(['docs/pulse/SPEC.md']), ['web']);
  assert.deepEqual(names(['apps/pulse/drizzle/0001_a.sql']), ['pulse', 'packages']);
});

test('runs an app for every other app whose source its tests read', () => {
  const root = new URL('../', import.meta.url);
  const files = execFileSync('git', ['ls-files', 'apps'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /\.test\.[cm]?tsx?$/.test(file));
  const reads = new Set();
  for (const file of files) {
    const reader = file.split('/')[1];
    const source = readFileSync(new URL(file, root), 'utf8');
    for (const [, read] of source.matchAll(/\.\.\/([a-z]+)\/src\b/g))
      if (read !== reader && JOBS.some((job) => job.name === read)) reads.add(`${reader} reads ${read}`);
  }
  assert.ok(reads.has('web reads projects') && reads.has('web reads pulse'), [...reads].join(', '));
  for (const entry of reads) {
    const [reader, read] = entry.split(' reads ');
    assert.ok(names([`apps/${read}/src/a.ts`]).includes(reader), entry);
  }
});

test('runs each app a change touches, in job order', () => {
  assert.deepEqual(names(['apps/pulse/src/a.ts', 'apps/crm/src/b.ts']), ['crm', 'pulse', 'web', 'packages']);
});

test('runs the packages job alone for package tests and fixtures', () => {
  assert.deepEqual(
    names(['packages/permissions/test/route-methods.json', 'packages/db/src/feed-delivery.db.test.ts']),
    ['packages'],
  );
});

test('runs nothing for docs, Markdown, data fixes and tools', () => {
  assert.deepEqual(
    names([
      'docs/DEPLOYMENT.md',
      'apps/wms/AGENTS.md',
      'CLAUDE.md',
      'deploy/data-fixes/2026-12-21-fix.sql',
      'tools/kitstak-mcp/src/index.ts',
      'deploy/tenant-guards/runtime.sql',
      '.github/workflows/nightly.yml',
    ]),
    [],
  );
});

test('runs every job for shared packages, deploy scripts, workflows and root files', () => {
  for (const path of [
    'packages/db/src/schema.ts',
    'deploy/ci/db-setup.sh',
    '.github/workflows/ci.yml',
    'packages/permissions/src/registry.ts',
    'pnpm-lock.yaml',
    'turbo.json',
    'apps/unknown/file.ts',
  ]) {
    assert.equal(selectJobs(['apps/projects/src/a.ts', path]), JOBS, path);
  }
});

test('reads Windows separators and skips blank lines', () => {
  assert.deepEqual(names(['apps\\ledger\\src\\a.ts', '', '  ']), ['ledger', 'packages']);
});

test('builds every app and none of the package jobs', () => {
  for (const job of JOBS) {
    assert.equal(
      job.build,
      !['packages', 'events', 'contracts', 'capabilities', 'notifications', 'documents', 'workflow'].includes(
        job.name,
      ),
      job.name,
    );
  }
});

test('names every job a change leaves out, so each still reports on the pull request', () => {
  const all = JOBS.map((job) => job.name);
  assert.deepEqual(skippedJobs(selectJobs(['docs/DEPLOYMENT.md'])), all);
  assert.deepEqual(skippedJobs(selectJobs(['turbo.json'])), []);
  const one = selectJobs(['apps/projects/src/app/page.tsx']);
  assert.deepEqual([...one.map((job) => job.name), ...skippedJobs(one)].sort(), [...all].sort());
  assert.ok(!skippedJobs(one).includes('projects'));
  assert.ok(!skippedJobs(one).includes('packages'));
});

test('runs the MCP server job for the server, the Projects schemas, the migrations it reads and shared code', () => {
  for (const path of [
    'tools/kitstak-mcp/src/index.ts',
    'tools/kitstak-mcp/test/access.test.ts',
    'tools/kitstak-mcp/package-lock.json',
    'tools\\kitstak-mcp\\src\\index.ts',
    'apps/projects/src/lib/program-types.ts',
    'apps/wms/drizzle/0001_new.sql',
    'packages/entitlements/src/read.ts',
    'packages/contracts/src/api-error.ts',
    '.github/workflows/ci.yml',
    'deploy/ci-scope.mjs',
    'pnpm-lock.yaml',
  ]) {
    assert.equal(needsMcp(['docs/DEPLOYMENT.md', path]), true, path);
  }
});

test('leaves the MCP server job out for docs and for other app code', () => {
  for (const path of [
    'tools/kitstak-mcp/README.md',
    'apps/crm/src/a.ts',
    'apps/projects/src/app/page.tsx',
    'apps/pulse/drizzle/0001_new.sql',
    'packages/db/src/feed-delivery.db.test.ts',
    'docs/DEPLOYMENT.md',
    '',
  ]) {
    assert.equal(needsMcp([path]), false, path);
  }
});
