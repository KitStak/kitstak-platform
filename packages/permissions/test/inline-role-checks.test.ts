// AZ-21. Every central check resolves through a registry id (wrappers.test.ts). What is left is code that
// compares a role name, or calls an app's old role function, next to the central check: owner-only rules,
// rules on one record, and flags a screen reads. This test freezes that set per file, so a new permission
// check cannot be written against a role name: it has to go through the app's `*Allows` function and a
// registry id. A file's count only goes down. Run `UPDATE_INLINE_ROLE_CHECKS=1 pnpm test` after removing one.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { PERMISSIONS } from '../src';
import frozen from './inline-role-checks.json';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const APPS = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const path = dir + '/' + entry.name;
    if (entry.isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

const TEST_FILE = /\.test\.|\/tests?\/|\/seed\/|__tests__|\/e2e\//;
const listed = new Map<string, string[]>();
/**
 * Server code: domain, repositories, services, route handlers and server actions. Each app's tree
 * is walked once: the PR-11 test asks for the same app once per unchecked permission (F-139).
 */
const serverFiles = (app: string): string[] => {
  let files = listed.get(app);
  if (!files) {
    files = walk(root + 'apps/' + app + '/src')
      .filter((file) => !TEST_FILE.test(file))
      .filter((file) => /\/src\/(server|app\/api)\//.test(file) || /\/actions(\/|\.ts)/.test(file))
      .map((file) => file.slice(root.length))
      .sort();
    listed.set(app, files);
  }
  return files;
};

/** A role name compared in code, or an app's old role function called directly. */
const ROLE_CHECK = new RegExp(
  [
    String.raw`(?:\.role|[oO]rgRole|\brole|legacyRole|userType)\s*[!=]==?\s*'[a-z_]+'`,
    String.raw`\broles\.(?:includes|some|every)\(`,
    String.raw`\brights\.includes\(`,
    String.raw`\b(?:isOrgAdmin|hasPermission|canCrew|canPulse|canOrg|canProject|rightsFor)\(`,
  ].join('|'),
  'g',
);

const source = new Map<string, string>();
const read = (file: string): string => {
  if (!source.has(file)) source.set(file, readFileSync(root + file, 'utf8'));
  return source.get(file)!;
};

it('writes no new permission check against a role name outside the central check', () => {
  const found: Record<string, number> = {};
  for (const app of APPS)
    for (const file of serverFiles(app)) {
      const count = read(file).match(ROLE_CHECK)?.length ?? 0;
      if (count) found[file] = count;
    }
  if (process.env.UPDATE_INLINE_ROLE_CHECKS === '1') {
    writeFileSync(
      fileURLToPath(new URL('./inline-role-checks.json', import.meta.url)),
      JSON.stringify(found, null, 2) + '\n',
    );
    return;
  }
  // Exact equality: a new comparison fails, and so does a stale entry after one is removed.
  expect(found).toEqual(frozen);
});

// Files that define or label a key, not check it.
const DEFINES =
  /\/rbac\/permissions\.ts$|\/permission-labels\.ts$|\/tenancy\/migrations\.ts$|\/auth\/permission/;

it('marks as unchecked only permissions that no server code names (PR-11)', () => {
  for (const def of PERMISSIONS.filter((p) => p.unchecked))
    for (const name of def.today) {
      const [model, key] = name.split(' ') as [string, string];
      if (!(APPS as readonly string[]).includes(model)) continue;
      const hits = serverFiles(model).filter(
        (file) => !DEFINES.test(file) && (read(file).includes(`'${key}'`) || read(file).includes(`"${key}"`)),
      );
      expect(hits, def.id + ' is marked unchecked but is named in server code').toEqual([]);
    }
});

it('names a function or access field that exists for every check that has no key today', () => {
  const all = [...APPS.flatMap((app) => walk(root + 'apps/' + app + '/src')), ...walk(root + 'packages')]
    .filter((file) => !TEST_FILE.test(file) && !file.includes('/packages/permissions/'))
    .map((file) => readFileSync(file, 'utf8'));
  for (const def of PERMISSIONS) {
    const functions = def.today.filter((name) => name.startsWith('fn ')).map((name) => name.slice(3));
    // A check with no name today is marked (new) in the registry document, and the other way round.
    if (functions.length)
      expect(def.unnamed === true || def.today.length > functions.length, def.id).toBe(true);
    for (const fn of functions) {
      // A function, or a field of an access object (`canAssignManagers` in the billing access).
      const declared = new RegExp(String.raw`\b(?:function|const)\s+${fn}\b|\breadonly ${fn}:`);
      expect(
        all.some((text) => declared.test(text)),
        def.id + ': ' + fn,
      ).toBe(true);
    }
  }
});
