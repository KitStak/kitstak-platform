// F-252: an app whose last deployment is older than the clone builds, and is not skipped.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const script = fileURLToPath(new URL('./vercel-ignore.sh', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'vercel-ignore-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
git('init', '-q');
git('-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-q', '--allow-empty', '-m', 'one');
const known = git('rev-parse', 'HEAD');

// Stands in for turbo-ignore, which answers "nothing changed" here.
writeFileSync(join(dir, 'npx'), '#!/bin/sh\necho asked turbo-ignore\nexit 0\n');
chmodSync(join(dir, 'npx'), 0o755);

const run = (env) => {
  const { VERCEL_GIT_COMMIT_MESSAGE, VERCEL_GIT_PREVIOUS_SHA, ...rest } = process.env;
  const result = spawnSync('bash', [script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...rest, PATH: `${dir}${delimiter}${process.env.PATH}`, ...env },
  });
  return { status: result.status, asked: result.stdout.includes('asked turbo-ignore') };
};

test('builds when the last deployment is not in the clone', () => {
  assert.deepEqual(run({ VERCEL_GIT_PREVIOUS_SHA: 'a'.repeat(40) }), { status: 1, asked: false });
});

test('asks turbo-ignore when the last deployment is there, or when there was none', () => {
  assert.deepEqual(run({ VERCEL_GIT_PREVIOUS_SHA: known }), { status: 0, asked: true });
  assert.deepEqual(run({}), { status: 0, asked: true });
});

test('skips a commit that says so, whatever was deployed last', () => {
  assert.deepEqual(
    run({
      VERCEL_GIT_COMMIT_MESSAGE: '[skip deploy] A change',
      VERCEL_GIT_PREVIOUS_SHA: 'a'.repeat(40),
    }),
    { status: 0, asked: false },
  );
});
