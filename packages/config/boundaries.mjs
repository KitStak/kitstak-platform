import ts from 'typescript';
import { capabilityViolation } from './capability-lint.mjs';
import { permissionCopy } from './permission-lint.mjs';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const apps = new Map(
  readdirSync(resolve(root, 'apps')).flatMap((app) => {
    const path = resolve(root, 'apps', app, 'package.json');
    return existsSync(path) ? [[JSON.parse(readFileSync(path, 'utf8')).name, app]] : [];
  }),
);
// Exact offline role snapshots, role backfill, Crew E2E helpers and marketing catalog edges.
// No runtime package or application may reuse these exceptions.
const tooling = JSON.parse(readFileSync(resolve(root, 'packages/config/tool-imports.json'), 'utf8'));
function violations(file, source, legacy = {}) {
  const debt = { ...legacy };
  const unused = new Set(tooling[file]);
  const owner = file.split('/')[0] === 'apps' ? file.split('/')[1] : null;
  const tests = /\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:test|tests|__tests__)\//.test(file);
  const errors = [];
  const provider = /^packages\/([^/]+)-bridge\//.exec(file)?.[1];
  const packageSource = !owner && file.includes('/src/');
  const domain =
    owner &&
    (file.includes('/src/server/domain/') ||
      file.startsWith('apps/crm/src/server/services/') ||
      file.startsWith('apps/wms/src/server/repositories/'));
  const ownedSchema = owner === 'projects' ? 'pm' : (owner ?? provider);
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const gate = !tests && (owner || /^packages\/[^/]+-bridge\/src\//.test(file));
  function walk(node) {
    if (gate) {
      const violation = capabilityViolation(node);
      if (violation) errors.push(violation);
    }
    if (owner && !tests && permissionCopy(node))
      errors.push('Derive ' + node.name.text + ' from @kitstak/permissions');
    let ref;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ref = node.moduleSpecifier;
    if (ts.isExternalModuleReference(node)) ref = node.expression;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) ref = node.argument.literal;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      ref = node.arguments[0];
    if (ref && ts.isStringLiteralLike(ref)) {
      const id = ref.text;
      const path =
        owner && id.startsWith('@/')
          ? relative(root, resolve(root, 'apps', owner, 'src', id.slice(2)))
          : id.startsWith('.') || id.startsWith('/')
            ? relative(root, resolve(root, dirname(file), id))
            : id;
      const app = apps.get(id.split('/')[0]) ?? /^apps\/([^/]+)/.exec(path)?.[1];
      const importedProvider = /^(?:@kitstak|packages)\/([^/]+)-bridge(?:\/|$)/.exec(path)?.[1];
      const tool = tooling[file]?.includes(path);
      if (tool) unused.delete(path);
      if (!owner && importedProvider && provider !== importedProvider && !tool)
        errors.push('Only apps can compose bridges: ' + id);
      if (app && owner !== app && !tool) errors.push('Use a shared package instead of ' + id);
      if (owner && !tests && /^(?:packages\/|@kitstak\/[^/]+\/src(?:\/|$))/.test(path))
        errors.push('Use the public package export for ' + id);
    }
    if (
      (domain || packageSource) &&
      !tests &&
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
    ) {
      for (const [match, schema, table] of node.text
        .toLowerCase()
        .matchAll(
          /(?:\b(?:from|join|update|into|using)\s+|,\s*)(?:only\s+)?"?(core|crm|pulse|crew|ledger|pm|wms)"?\s*\.\s*"?([a-z_0-9]+)/g,
        )) {
        // Avoid mistaking sentence breaks ("from Pulse. Edit ...") for SQL.
        if (
          /\.\s/.test(match) &&
          !/\b(?:select|update|delete|merge|insert|join|only)\b/i.test(node.text) &&
          !node.text.trimStart().toLowerCase().startsWith(match)
        )
          continue;
        if (schema === ownedSchema || (packageSource && schema === 'core')) continue;
        const key = schema + '.' + table;
        if (debt[key] > 0) debt[key]--;
        else errors.push('Use a shared adapter for ' + key);
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  for (const path of unused) errors.push('Remove obsolete tool import for ' + path);
  for (const [key, n] of Object.entries(debt))
    if (n > 0) errors.push('Reduce the domain SQL inventory for ' + key + ' by ' + n);
  return errors;
}
const probe = 'apps/crm/src/server/a.ts';
for (const code of [
  'function canAccess(tenant, actor) { return true }',
  'const domainAccess = () => true',
  "class Gate { ['canAccess']() { return true } }",
  "const overrides = { 'crm.wms.activity': { mode: 'read', requires: ['crm','wms'] } }",
  "import { authorize as decision } from '@kitstak/permissions'",
  "export { authorize } from '@kitstak/permissions'",
  "const { authorize } = require('@kitstak/permissions')",
  "const mod = await import('@kitstak/permissions')",
  "import permissions = require('@kitstak/permissions')",
  "export * as permissions from '@kitstak/permissions'",
  "import * as permissions from '@kitstak/permissions'",
  "const ROLE_PERMISSIONS = Object.freeze({admin:['item:write']})",
  "const access = { viewer: ['crm.boards.read'] } as const",
  "const APP_ACTION_MIN = { 'board:read': 'viewer' }",

  "import type {A} from '../../../pulse/src/a'",
  "export * from 'kitstak-wms'",
  "require('kitstak-crew/a')",
  "import('kitstak-ledger')",
  "type A=import('@kitstak/db/src/a').A",
  "import '../../../../packages/db/src/a'",
])
  assert.equal(violations(probe, code).length, 1, code);
assert.deepEqual(violations(probe, "import { canAccess, domainAccess } from '@kitstak/capabilities'"), []);
assert.equal(violations('packages/crew-bridge/src/auth.ts', 'const canAccess = () => true').length, 1);
assert.deepEqual(violations(probe, "type Role = import('@kitstak/permissions').RoleAssignment"), []);
assert.deepEqual(violations(probe, "import '@kitstak/db'; import './local';"), []);
assert.equal(violations('packages/foo/src/x.ts', "import 'kitstak-wms'").length, 1);
assert.equal(violations('apps/pulse/src/server/domain/a.ts', 'sql`select id from crm.items`').length, 1);
const domain = 'apps/pulse/src/server/domain/a.ts';
const fixture = 'sql`select id from pulse.jobs j, core.customers c`';
assert.deepEqual(violations(domain, fixture, { 'core.customers': 1 }), []);
assert.equal(violations(domain, fixture, { 'core.customers': 2 }).length, 1);
assert.equal(violations(domain, fixture + ';' + fixture, { 'core.customers': 1 }).length, 1);
assert.equal(violations(domain, 'sql`delete from pulse.jobs using core.customers c`').length, 1);
// R-5: a new import cannot couple a package to an app or to a different provider.
const bridge = 'packages/crew-bridge/src/a.ts';
assert.equal(violations(bridge, "export * from '@kitstak/ledger-bridge/types'").length, 1);
assert.equal(violations(bridge, "require('../../pulse-bridge/src/a')").length, 1);
assert.deepEqual(violations(bridge, "import './local'; import '@kitstak/db'"), []);
assert.equal(violations(probe, "import '@/../../wms/src/a'").length, 1);
assert.equal(violations(probe, "import foo = require('kitstak-pulse')").length, 1);
assert.equal(violations('packages/foo/lib/a.ts', "import('kitstak-wms')").length, 1);
assert.equal(violations(domain, 'sql`select id from ONLY "crm" . "items"`').length, 1);
assert.equal(violations(domain, 'sql`select id from "crm" . "items"`').length, 1);
assert.deepEqual(violations(bridge, 'sql`select id from crew.entries join core.member`'), []);
assert.equal(violations(bridge, 'sql`select id from ledger.bills`').length, 1);
assert.equal(violations('packages/db/src/new.ts', 'sql`select id from crm.items`').length, 1);
assert.equal(violations('packages/db/src/new.ts', "import '@kitstak/crew-bridge'").length, 1);
assert.ok(
  violations('packages/permissions/scripts/effective.ts', "import '../../../apps/crew/src/private'").includes(
    'Use a shared package instead of ../../../apps/crew/src/private',
  ),
);
assert.deepEqual(violations('apps/crew/e2e/support/test.ts', ''), [
  'Remove obsolete tool import for apps/ledger/e2e/support/e2e-db',
]);
assert.deepEqual(violations(domain, "return 'From a job that came from Crew. Every class has a wage.'"), []);
assert.equal(violations('packages/db/index.ts', "export * from '@kitstak/ledger-bridge/types'").length, 1);
const files = execFileSync('git', ['ls-files', '-z', 'apps', 'packages'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 16000000,
})
  .split('\0')
  .filter((f) => /\.[cm]?[jt]sx?$/.test(f) && existsSync(resolve(root, f)));
// Keep existing provider reads bounded until they can move into their own bridges.
// The package inventory includes literal references in registry descriptions and DB fixtures.
const baseline = {
  ...JSON.parse(readFileSync(resolve(root, 'packages/config/domain-sql.json'), 'utf8')),
  ...JSON.parse(readFileSync(resolve(root, 'packages/config/package-sql.json'), 'utf8')),
};
for (const file of Object.keys(tooling))
  assert.ok(files.includes(file), 'Remove obsolete tool imports for ' + file);
for (const file of Object.keys(baseline))
  assert.ok(files.includes(file), 'Remove obsolete SQL inventory for ' + file);
for (const file of files) {
  for (const message of violations(file, readFileSync(resolve(root, file), 'utf8'), baseline[file])) {
    console.error(file, message);
    process.exitCode = 1;
  }
}
console.log('Checked ' + files.length + ' files for application and package boundaries.');
