// AZ-21. Every central check resolves through a registry id (wrappers.test.ts). What is left is code that
// compares a role name, or calls an app's old role function, next to the central check: owner-only rules,
// rules on one record, and flags a screen reads. This test freezes that set per file, so a new permission
// check cannot be written against a role name: it has to go through the app's `*Allows` function and a
// registry id. A file's count only goes down. An app that is done has its own
// list in `role-names/` instead, with a reason for each comparison. Run `UPDATE_INLINE_ROLE_CHECKS=1 pnpm test` after removing one.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

/** The same, and any other name for a role (`actorRole`) or a list of roles, for an app that has a list below. */
const ROLE_NAME = new RegExp(
  ROLE_CHECK.source + String.raw`|\b\w+Role\s*[!=]==?\s*'[a-z_]+'|\.includes\([\w.!?]*[rR]ole\)`,
  'g',
);
/** The calls that ask a role function. They have to be gone, not listed. */
const ROLE_FUNCTION =
  /^(?:rights\.includes|isOrgAdmin|hasPermission|canCrew|canPulse|canOrg|canProject|rightsFor)\($/;

const source = new Map<string, string>();
const read = (file: string): string => {
  if (!source.has(file)) source.set(file, readFileSync(root + file, 'utf8'));
  return source.get(file)!;
};

/**
 * An app that has moved its permission checks (AZ-21) writes down what is left in `role-names/<app>.json`: each
 * comparison with its count and why it stays. Its old role functions are gone from server
 * code, so they cannot be on the list.
 */
interface RoleName {
  readonly file: string;
  readonly compares: string;
  readonly count: number;
  readonly kind: string;
  readonly why: string;
}
/**
 * What a comparison that stays is for. `rule` does decide something, on top of the central check or before anyone
 * holds a grant: it is about the role itself (only an owner makes an owner), and no permission says that. `rows`
 * decides which records a role reaches. The others allow and refuse nothing.
 */
const KINDS = ['rule', 'rows', 'screen', 'member', 'recipient', 'data', 'seed', 'mapping'];
const lists = fileURLToPath(new URL('./role-names/', import.meta.url));
const moved = new Map(
  APPS.filter((app) => existsSync(lists + app + '.json')).map((app) => [
    app as string,
    JSON.parse(readFileSync(lists + app + '.json', 'utf8')) as RoleName[],
  ]),
);

it.each([...moved.keys()])('%s compares a role name only where its list says why (AZ-21)', (app) => {
  const found = new Map<string, number>();
  for (const file of serverFiles(app))
    for (const [text] of read(file).matchAll(ROLE_NAME)) {
      const key = file + ' | ' + text.replace(/\s+/g, ' ');
      found.set(key, (found.get(key) ?? 0) + 1);
    }
  const list = moved.get(app)!;
  // Exact equality: a new comparison fails, and so does an entry left behind after one is removed.
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(list.map((entry) => [entry.file + ' | ' + entry.compares, entry.count])),
  );
  for (const entry of list) {
    const name = entry.file + ' | ' + entry.compares;
    expect(entry.compares, name + ' calls a role function').not.toMatch(ROLE_FUNCTION);
    expect(KINDS, name).toContain(entry.kind);
    expect(entry.why.length, name + ' needs a reason').toBeGreaterThan(20);
  }
});

it('writes no new permission check against a role name outside the central check', () => {
  const found: Record<string, number> = {};
  for (const app of APPS.filter((name) => !moved.has(name)))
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
  // The counts of an app that has its own list are not read any more. They go away with the last app.
  expect(found).toEqual(
    Object.fromEntries(Object.entries(frozen).filter(([file]) => !moved.has(file.split('/')[1]!))),
  );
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

/** Checked, but not by its key in the app's server code: the file that makes the check and the text that shows it. */
const CHECKED_IN: Readonly<Record<string, { file: string; text: string }>> = {
  // Closed for everyone, owners included (F-120), so no role decides it.
  'crm org:delete': { file: 'packages/auth/src/org-delete-guard.ts', text: 'ctx.path === ORG_DELETE_PATH' },
  // The CRM asks for the registry id (`adminMay`), not the older key.
  'crm update:moderate': {
    file: 'apps/crm/src/server/services/updates.ts',
    text: "adminMay(ctx, 'crm.updates.moderate')",
  },
  // The import action calls `canImportStream`, which asks for this key.
  'pulse import:run': { file: 'apps/pulse/src/lib/permissions.ts', text: "canPulse(role, 'import:run')" },
};

// The WMS names its keys in shared constants outside server code; `unenforced.test.ts` reads its whole tree.
it('finds in server code every permission that is not marked unchecked (AZ-10)', () => {
  const missing: string[] = [];
  for (const def of PERMISSIONS.filter((p) => !p.unchecked))
    for (const name of def.today) {
      const [model, key] = name.split(' ') as [string, string];
      if (model === 'wms' || !(APPS as readonly string[]).includes(model)) continue;
      // A key is a quoted string; a check that has no key is named by its function.
      const named = serverFiles(model).some((file) =>
        /^[A-Za-z]+$/.test(key)
          ? read(file).includes(key)
          : !DEFINES.test(file) && (read(file).includes(`'${key}'`) || read(file).includes(`"${key}"`)),
      );
      if (!named) missing.push(name);
    }
  expect(missing.sort(), 'declared, not marked unchecked, and named by no server code').toEqual(
    Object.keys(CHECKED_IN).sort(),
  );
  for (const [name, { file, text }] of Object.entries(CHECKED_IN))
    expect(read(file).includes(text), name + ' is checked in ' + file).toBe(true);
});
