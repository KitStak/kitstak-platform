import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('Turbo cannot silently skip workspace verification', () => {
  const projects = JSON.parse(
    execSync('pnpm -r list --depth -1 --json', {
      cwd: new URL('../../', import.meta.url),
      encoding: 'utf8',
    }),
  );
  assert.ok(projects.length > 1);
  for (const project of projects) {
    const { scripts } = JSON.parse(readFileSync(join(project.path, 'package.json'), 'utf8'));
    for (const task of ['lint', 'typecheck', 'test']) {
      assert.ok(scripts?.[task]?.trim(), project.name + ' must declare ' + task);
    }
  }
});
