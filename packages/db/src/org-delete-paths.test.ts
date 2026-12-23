/**
 * LIFE-06, SL-6: no code path hard-deletes an organization. Deleting a `core.organization` row
 * cascades through every app with no export and no restore, so:
 *
 *  - customers cannot (F-120: `@kitstak/auth` closes Better Auth's delete endpoint);
 *  - no runtime database role can (`deploy/tenant-guards/runtime.sql` revokes DELETE and TRUNCATE,
 *    checked by `packages/config-matrix/scripts/service-isolation.ts`);
 *  - and no application source does, which is what this file keeps true. It reads every source and
 *    script file of every app and package. Only tests, test helpers and the two local seeds below
 *    may delete an organization, and each seed must keep its own refusal to run on production.
 *
 * Closing an organization for real is a reviewed, dated data fix in `deploy/data-fixes/`, run by a
 * person after a backup (`docs/DEPLOYMENT.md`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Ways a source file deletes an organization: raw SQL, the drizzle builder, Better Auth's API. */
const ORG_DELETE = [
  /delete\s+from\s+"?core"?\."?organization"?(?![\w"]*_)\b/i,
  /truncate\s+(table\s+)?"?core"?\."?organization"?\b/i,
  /\.delete\(\s*(?:schema\.)?organization\s*\)/,
  /\bdeleteOrganization\s*\(/,
];

/** Test code: its organizations are throwaway rows it made itself. */
const TEST_FILE =
  /(\.test\.[cm]?tsx?$|\.spec\.ts$|\/__tests__\/|\/tests?\/|\/testing\/|\/e2e\/|test-support\.ts$|\/config-matrix\/)/;

/** Local seeds that reset their own demo organization. Each must refuse production itself. */
const SEEDS: Readonly<Record<string, RegExp>> = {
  'apps/crm/src/server/db/seed/index.ts': /Refusing to seed in production/,
  'apps/ledger/src/server/db/seed/load-fixture.ts': /assertLocal\(\)/,
};

function walk(dir: string, out: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === 'node_modules' || name === '.next' || name === 'dist' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|mjs|cjs|js)$/.test(name)) out.push(full);
  }
}

function sourceFiles(): string[] {
  const out: string[] = [];
  for (const group of ['apps', 'packages', 'tools']) {
    let members: string[];
    try {
      members = readdirSync(path.join(repo, group));
    } catch {
      continue;
    }
    for (const member of members)
      for (const part of ['src', 'scripts']) walk(path.join(repo, group, member, part), out);
  }
  return out.map((file) => path.relative(repo, file).split(path.sep).join('/'));
}

describe('no code path hard-deletes an organization (LIFE-06)', () => {
  const deleting = sourceFiles().filter((file) => {
    if (file === 'packages/db/src/org-delete-paths.test.ts') return false;
    const text = readFileSync(path.join(repo, file), 'utf8');
    return ORG_DELETE.some((pattern) => pattern.test(text));
  });

  it('reads the source tree', () => {
    expect(sourceFiles().length).toBeGreaterThan(1000);
  });

  it('only tests and the known local seeds delete an organization', () => {
    expect(deleting.filter((file) => !TEST_FILE.test(file) && !(file in SEEDS))).toEqual([]);
  });

  it('each seed that resets its demo organization refuses production', () => {
    for (const [file, guard] of Object.entries(SEEDS)) {
      expect(deleting, `${file} still deletes its demo organization`).toContain(file);
      expect(readFileSync(path.join(repo, file), 'utf8'), `${file} keeps its production guard`).toMatch(
        guard,
      );
    }
  });

  it('the auth layer still closes the delete endpoint (F-120)', () => {
    const options = readFileSync(path.join(repo, 'packages/auth/src/options.ts'), 'utf8');
    expect(options).toMatch(/disableOrganizationDeletion:\s*true/);
  });

  it('the restricted roles revoke delete on the organization table', () => {
    const runtime = readFileSync(path.join(repo, 'deploy/tenant-guards/runtime.sql'), 'utf8');
    expect(runtime).toMatch(/REVOKE DELETE, TRUNCATE ON core\.organization FROM kitstak_portal/);
    expect(runtime).toMatch(/may delete organizations/);
  });
});
