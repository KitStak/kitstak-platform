/**
 * No grant path without the common rule for sensitive permissions (AZ-22, `src/sensitive.ts`). Every source file
 * that writes a table deciding what a person may do (a role assignment, a role's permissions, an organization
 * role, a billing manager, a project role, a default member role) must reach the rule: it imports
 * `sensitiveGrantRefusal`, `defaultRoleRefusal` or `grantRefusal`, or a gateway listed in `sensitive-paths.json`
 * that calls the rule for it. A file that does neither is listed there under `exceptions` with the reason, which
 * is the list of open items in PERMISSION_REGISTRY.md section 5.7. A new writer fails here until it is one or the
 * other, and so does an entry that is no longer needed.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import paths from './sensitive-paths.json';

const ROOT = join(__dirname, '..', '..', '..');
const SKIP_DIR = new Set([
  'node_modules',
  '.next',
  'dist',
  'e2e',
  'seed',
  'scripts',
  'test',
  'tests',
  'testing',
  '__tests__',
  '__fixtures__',
  'config-matrix',
]);
const SKIP_FILE = /\.(test|spec|d)\.tsx?$/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.tsx?$/.test(name) && !SKIP_FILE.test(name)) out.push(path);
  }
  return out;
}

function allSources(): string[] {
  const out: string[] = [];
  for (const group of ['apps', 'packages', 'tools'])
    for (const name of readdirSync(join(ROOT, group))) {
      if (SKIP_DIR.has(name)) continue;
      const src = join(ROOT, group, name, 'src');
      try {
        if (statSync(src).isDirectory()) sourceFiles(src, out);
      } catch {
        // A workspace folder with no src.
      }
    }
  return out;
}

/** Tables whose rows decide what a person may do. Raw SQL names, then the Drizzle tables. */
const SQL_TABLES = 'member_roles|role_permissions|roles|user_roles|project_members|billing_managers';
const DRIZZLE_TABLES = 'memberRoles|rolePermissions|roles|userRoles|projectMembers|billingManagers|member';
const WRITES: readonly RegExp[] = [
  new RegExp(`\\b(insert\\s+into|update|delete\\s+from)\\s+"?[a-z_]+"?\\."?(${SQL_TABLES})"?(?![a-z_])`, 'i'),
  new RegExp(`\\.(insert|update|delete)\\(\\s*(?:s\\.|schema\\.)?(${DRIZZLE_TABLES})\\s*\\)`),
  // A default member role is a grant to every member at once.
  /\bdefault_member_role"?\s*=/i,
];
const ALIAS = new RegExp(`\\bconst\\s+(\\w+)\\s*=\\s*(?:s|schema)\\.(${DRIZZLE_TABLES})\\s*;`, 'g');

/** Does this file write a grant table? Comments do not count. */
export function writesGrants(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  if (WRITES.some((pattern) => pattern.test(code))) return true;
  for (const [, alias] of code.matchAll(ALIAS))
    if (new RegExp(`\\.(insert|update|delete)\\(\\s*${alias}\\s*\\)`).test(code)) return true;
  // The settings row that holds the default member role, written through Drizzle.
  return /\.update\(\s*settings\s*\)/.test(code) && /\bdefaultMemberRole\b/.test(code);
}

const RULE = ['sensitiveGrantRefusal', 'defaultRoleRefusal', 'grantRefusal'];

/** The names a file imports, from any module. */
function imported(source: string): Set<string> {
  const names = new Set<string>();
  for (const [, list] of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"][^'"]+['"]/g))
    for (const part of list!.split(','))
      names.add(
        part
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0]!,
      );
  return names;
}

export function reachesRule(source: string, gateways: readonly string[]): boolean {
  const names = imported(source);
  return [...RULE, ...gateways].some((name) => names.has(name));
}

const rel = (path: string) => relative(ROOT, path).split(sep).join('/');
const gateways = Object.keys(paths.gateways);
const exceptions = paths.exceptions as Record<string, string>;
const writers = allSources()
  .map((path) => ({ path: rel(path), source: readFileSync(path, 'utf8') }))
  .filter((file) => writesGrants(file.source));

describe('grant paths and the common rule for sensitive permissions', () => {
  it('finds the grant writers of every app', () => {
    const found = new Set(writers.map((file) => file.path));
    for (const known of [
      'packages/db/src/member-roles.ts',
      'packages/billing/src/server/access.ts',
      'apps/projects/src/server/domain/projects.ts',
      'apps/pulse/src/server/domain/settings.ts',
      'apps/crew/src/server/domain/sites.ts',
      'apps/wms/src/server/repositories/roles.ts',
      'apps/crm/src/server/services/members.ts',
    ])
      expect(found.has(known), known).toBe(true);
  });

  it('has the rule, a gateway to it, or a listed reason on every file that writes a grant', () => {
    const missing = writers
      .filter((file) => !reachesRule(file.source, gateways) && !exceptions[file.path])
      .map((file) => file.path);
    expect(missing, 'add the common rule, or an entry with a reason in sensitive-paths.json').toEqual([]);
  });

  it('keeps no exception that is no longer needed', () => {
    const live = new Map(writers.map((file) => [file.path, file.source]));
    const stale = Object.keys(exceptions).filter(
      (path) => !live.has(path) || reachesRule(live.get(path)!, gateways),
    );
    expect(stale).toEqual([]);
  });

  it('gives a reason for every exception and gateway, and every gateway reaches the rule itself', () => {
    for (const [path, reason] of Object.entries(exceptions)) expect(reason.length, path).toBeGreaterThan(20);
    const all = allSources().map((path) => readFileSync(path, 'utf8'));
    for (const [name, entry] of Object.entries(
      paths.gateways as Record<string, { file: string; reason: string }>,
    )) {
      expect(entry.reason.length, name).toBeGreaterThan(20);
      const source = readFileSync(join(ROOT, entry.file), 'utf8');
      expect(new RegExp(`export (async )?(function|const) ${name}\\b`).test(source), name).toBe(true);
      expect(
        RULE.some((rule) => new RegExp(`\\b${rule}\\(`).test(source)),
        name,
      ).toBe(true);
    }
    expect(all.length).toBeGreaterThan(1000);
  });

  it('recognises a writer and the rule in a sample', () => {
    const bare =
      "await tx.insert(memberRoles).values({ orgId, userId, app: 'core', template: 'core.owner' });";
    expect(writesGrants(bare)).toBe(true);
    expect(writesGrants('sql`insert into core.member_roles(org_id) values (${id})`')).toBe(true);
    expect(writesGrants('sql`UPDATE pulse.settings SET default_member_role = ${role}`')).toBe(true);
    expect(writesGrants('const r = s.roles;\nawait tx.update(r).set({ name });')).toBe(true);
    expect(writesGrants('// tx.insert(memberRoles)\nawait tx.select().from(memberRoles);')).toBe(false);
    expect(reachesRule(bare, [])).toBe(false);
    expect(reachesRule("import { sensitiveGrantRefusal } from '@kitstak/permissions';\n" + bare, [])).toBe(
      true,
    );
    expect(reachesRule("import { replaceAppTemplate } from '@kitstak/db/member-roles';\n" + bare, [])).toBe(
      false,
    );
    expect(
      reachesRule("import { replaceAppTemplate } from '@kitstak/db/member-roles';\n" + bare, [
        'replaceAppTemplate',
      ]),
    ).toBe(true);
  });
});
