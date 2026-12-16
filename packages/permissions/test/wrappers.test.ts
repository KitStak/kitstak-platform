// T-08. Exercise the actual wrapper call sites in addition to the compile-time and
// runtime gates. Catch untyped callers and spreads which could silently override a grant.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

import { appOf, assignTemplate, authorize, fromToday, getPermission, homeApp } from '../src';
import { TEMPLATES } from '../src/templates';
import { legacyGrants } from './legacy-grants';
import { exportedMethods, isRouteFile, reviewRoutes, routeRows, type RouteRow } from './route-manifest';
import specialGates from './special-gates.json';

const apps = fileURLToPath(new URL('../../../apps/', import.meta.url));
const positions = new Map<string, number | 'direct' | 'portal'>([
  ['agentAction', 'direct'],
  ['portalAllows', 'portal'],
  ['tenancyRoute', 'direct'],
  ['projectLinkRoutes', 'direct'],
  ['projectTasksRoutes', 'direct'],
  ['withApi', 0],
  ['defineRoute', 0],
  ['apiRoute', 1],
  ['apiUploadRoute', 1],
  ['apiFileRoute', 1],
  ['apiCsvRoute', 1],
  ['csvRoute', 1],
  ['fileRoute', 1],
  ['kioskRoute', 1],
  ['runAction', 3],
  ['runPublicAction', 3],
]);

function declared(grant?: ts.Expression) {
  if (!grant) return false;
  if (ts.isArrayLiteralExpression(grant)) return grant.elements.length > 0;
  return !['undefined', 'null', "''", '""', 'false'].includes(grant.getText());
}

function explicit(options?: ts.Expression) {
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  for (const field of [...options.properties].reverse()) {
    if (ts.isSpreadAssignment(field)) return false;
    if (field.name && ts.isIdentifier(field.name) && field.name.text === 'permission') {
      if (ts.isShorthandPropertyAssignment(field)) return true;
      if (!ts.isPropertyAssignment(field)) return false;
      return declared(field.initializer);
    }
  }
  return false;
}

// Dynamic gates and multi-permission expressions are recorded verbatim. Do not
// assume an OR or AND policy, or claim the wrapper decision is a live HTTP status.
type Gate = {
  path: string;
  line: number;
  wrapper: string;
  operation: string;
  expression: string;
  literals: string[];
};

function complete(parts: string[][]) {
  return parts.every((part) => part.length > 0) ? parts.flat() : [];
}

// Follow WMS permission constants without evaluating server modules. Anything
// computed at request time stays an unresolved expression in the inventory.
function permissionConstants(root: string) {
  const cache = new Map<string, ts.SourceFile>();
  function literals(expr: ts.Expression, key?: string, depth = 0): string[] {
    const next = (value: ts.Expression, member?: string) => literals(value, member, depth + 1);
    if (depth > 10) return [];
    if (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) return next(expr.expression, key);
    if (ts.isStringLiteralLike(expr)) return [expr.text];
    // A partially resolved array would hide an unchecked branch from CI.
    if (ts.isArrayLiteralExpression(expr)) return complete(expr.elements.map((item) => next(item)));
    if (ts.isSpreadElement(expr)) return next(expr.expression);
    if (ts.isNewExpression(expr) && expr.expression.getText() === 'Set' && expr.arguments?.length === 1)
      return next(expr.arguments[0]);
    if (
      ts.isCallExpression(expr) &&
      expr.expression.getText() === 'Object.values' &&
      expr.arguments.length === 1
    )
      return next(expr.arguments[0], '*');
    if (ts.isObjectLiteralExpression(expr) && key === '*')
      return complete(expr.properties.map((p) => (ts.isPropertyAssignment(p) ? next(p.initializer) : [])));
    if (ts.isPropertyAccessExpression(expr)) return next(expr.expression, expr.name.text);
    if (ts.isObjectLiteralExpression(expr) && key) {
      for (const prop of [...expr.properties].reverse()) {
        if (!prop.name || ts.isComputedPropertyName(prop.name)) return [];
        if (prop.name.getText() === key || (ts.isStringLiteralLike(prop.name) && prop.name.text === key))
          return ts.isPropertyAssignment(prop) ? next(prop.initializer) : [];
      }
      return [];
    }
    if (!ts.isIdentifier(expr)) return [];
    let file = expr.getSourceFile();
    let name = expr.text;
    for (const stmt of file.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      const names = stmt.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) continue;
      const binding = names.elements.find((item) => item.name.text === name);
      if (!binding) continue;
      const spec = stmt.moduleSpecifier.text;
      if (!(spec.startsWith('@/') || spec.startsWith('.'))) return [];
      const path =
        (spec.startsWith('@/') ? resolve(root, spec.slice(2)) : resolve(dirname(file.fileName), spec)) +
        '.ts';
      if (!path.startsWith(root + '/') || !existsSync(path)) return [];
      if (!cache.has(path))
        cache.set(path, ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true));
      file = cache.get(path)!;
      name = binding.propertyName?.text ?? name;
      break;
    }
    for (const stmt of file.statements) {
      if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
      const declaration = stmt.declarationList.declarations.find((item) => item.name.getText() === name);
      if (declaration?.initializer) return next(declaration.initializer, key);
    }
    return [];
  }
  return literals;
}
function inspect(
  path: string,
  source: string,
  root = '',
  constants?: ReturnType<typeof permissionConstants>,
) {
  const gates: Gate[] = [];
  const ast = ts.createSourceFile(resolve(root, path), source, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  let calls = 0;
  const bindings = new Map(positions);
  for (const stmt of ast.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const names = stmt.importClause?.namedBindings;
    if (names && ts.isNamedImports(names))
      for (const name of names.elements) {
        if (!name.propertyName) continue;
        const pos = positions.get(name.propertyName.text);
        if (pos !== undefined) bindings.set(name.name.text, pos);
      }
  }
  function walk(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      const pos = ts.isIdentifier(name) ? bindings.get(name.text) : undefined;
      if (pos !== undefined) {
        calls++;
        const options = typeof pos === 'number' ? node.arguments[pos] : undefined;
        const field =
          options && ts.isObjectLiteralExpression(options)
            ? options.properties.findLast((p) => p.name?.getText() === 'permission')
            : undefined;
        const grant =
          typeof pos === 'number'
            ? field && ts.isPropertyAssignment(field)
              ? field.initializer
              : field && ts.isShorthandPropertyAssignment(field)
                ? field.name
                : undefined
            : node.arguments[pos === 'portal' ? 2 : 1];
        const found = typeof pos === 'number' ? explicit(options) : declared(grant);
        if (grant) {
          const items = ts.isArrayLiteralExpression(grant) ? [...grant.elements] : [grant];
          const operation = ts.findAncestor(
            node,
            (n) => ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n),
          );
          gates.push({
            path,
            line: ast.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            wrapper: name.getText(),
            operation:
              operation && (ts.isVariableDeclaration(operation) || ts.isPropertyAssignment(operation))
                ? operation.name.getText()
                : '',
            expression: grant.getText(),
            literals: constants
              ? constants(grant)
              : complete(items.map((item) => (ts.isStringLiteralLike(item) ? [item.text] : []))),
          });
        }
        if (!found) errors.push(path + ':' + (ast.getLineAndCharacterOfPosition(node.getStart()).line + 1));
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return { ast, calls, errors, gates };
}

it('refuses missing, empty, aliased and overwritten permission declarations', () => {
  const bad = inspect(
    'bad.ts',
    `
    import {apiRoute as handle} from './api';
    handle(fn);
    tenancyRoute(name);
    agentAction(level, undefined, operation);
    defineRoute({permission: []});
    runAction(schema, input, fn, { permission, ...extras });
    api.withApi({permission: undefined}, fn);
  `,
  );
  expect(bad.errors).toHaveLength(6);
});

const baseline = legacyGrants();
it('covers exactly the committed role baselines, including add-ons and project relationships', () => {
  expect(TEMPLATES.map((t) => t.id).sort()).toEqual([...baseline.keys()].sort());
  for (const role of TEMPLATES) expect([...role.permissions].sort(), role.id).toEqual(baseline.get(role.id));
});
function routeGrants(app: string, gate: Gate) {
  const mappings = gate.literals.map((key) => {
    if (app === 'pulse' && key === 'money:read') return fromToday('pulse', 'canSeeMoney');
    return getPermission(key) ? [key] : fromToday(app, key);
  });
  if (mappings.some((m) => !m.length)) return [];
  const ids = [...new Set(mappings.flat())];
  if (
    ids.some(
      (id) => appOf(id) !== app && !(appOf(id) === 'core' && ['portal', 'projects', 'crm'].includes(app)),
    )
  )
    return [];
  return ids;
}

// Session-only, public, membership, claim and role gates and factory delegates
// require explicit review per call site. A new or downgraded gate, even a
// duplicate of an existing call, must not silently disappear from the matrix.
function unclassified(app: string, gates: Gate[]) {
  return gates
    .filter((gate) => !routeGrants(app, gate).length)
    .map((gate) => [gate.path, gate.wrapper, gate.operation || '-', gate.expression].join(' '))
    .sort();
}
it('rejects unknown names, partial constants and unreviewed session/public bypasses', () => {
  const gates = inspect(
    'fixture.ts',
    `
 const perms = ['settings.users.view',dynamic()];
 defineRoute({permission:perms});
 defineRoute({permission:['settings.users.view','typo']});
 defineRoute({permission:'public'});
 defineRoute({permission:'crew.pay.read'});
 defineRoute({permission:'session'});
 defineRoute({permission:'settings.users.view'});
 `,
    '',
    permissionConstants(''),
  ).gates;
  const unknown = unclassified('wms', gates);
  expect(unknown).toHaveLength(5);
  expect(unknown.some((row) => specialGates.wms.includes(row))).toBe(false);
});

function inventory(app: string, gates: Gate[]) {
  expect(unclassified(app, gates)).toEqual(specialGates[app as keyof typeof specialGates]);
  const decisions: Record<string, Record<string, number>> = {};
  const rows = gates.map((gate) => {
    const permissions = routeGrants(app, gate);
    for (const permission of permissions) {
      if (decisions[permission]) continue;
      const home = homeApp(appOf(permission));
      const results: Record<string, number> = {};
      for (const [id, held] of baseline) {
        if (!id.startsWith(home + '.')) continue;
        const actor = {
          kind: 'session',
          userId: 'user',
          orgId: 'org',
          assignments: [assignTemplate(id)],
        } as const;
        const decide = (orgId: string, locked = false) => {
          const answer = authorize(actor, permission, { orgId }, { entitlements: locked ? {} : 'gated' });
          return answer.allow ? 200 : answer.status;
        };
        results[id] = decide('org');
        expect(results[id], permission + ' ' + id).toBe(held.includes(permission) ? 200 : 403);
        expect(decide('other')).toBe(404);
        if (home !== 'core') {
          expect(decide('org', true)).toBe(402);
          expect(
            authorize(
              actor,
              permission,
              { orgId: 'org' },
              { entitlements: { [home]: 'view_only' }, write: true },
            ),
          ).toMatchObject({ allow: false, status: 402 });
        }
        // Losing a role or a token scope must refuse even a formerly valid principal.
        if (held.includes(permission)) {
          expect(
            authorize({ ...actor, assignments: [] }, permission, { orgId: 'org' }, { entitlements: 'gated' }),
          ).toMatchObject({ allow: false, status: 403 });
          expect(
            authorize(
              { ...actor, kind: 'token', tokenAllows: [] },
              permission,
              { orgId: 'org' },
              { entitlements: 'gated' },
            ),
          ).toMatchObject({ allow: false, status: 403 });
        }
      }
      expect(Object.keys(results).length).toBeGreaterThan(0);
      decisions[permission] = results;
    }
    return { ...gate, permissions };
  });
  expect(Object.keys(decisions).length).toBeGreaterThan(0);
  const out = process.env.KITSTAK_ROLE_REPORT_DIR;
  if (out)
    writeFileSync(
      resolve(out, 'roles-' + app + '.json'),
      JSON.stringify({ app, rows, authorizeByTemplate: decisions }, null, 2) + '\n',
    );
}
it.each(['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'])(
  '%s declares the permission on every wrapper invocation',
  (app) => {
    let calls = 0;
    const gates: Gate[] = [];
    const errors: string[] = [];
    const routes: RouteRow[] = [];
    const dir = resolve(apps, app, 'src');
    const constants = app === 'wms' ? permissionConstants(dir) : undefined;
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      const isRoute = isRouteFile(file);
      if (!isRoute && (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file) || file.includes('__tests__')))
        continue;
      const source = readFileSync(resolve(dir, file), 'utf8');
      // Client hooks such as the keyboard cursor's runAction are unrelated to server wrappers.
      if (file.endsWith('.tsx') && /^\s*['"]use client['"]/.test(source)) continue;
      if (!isRoute && !Array.from(positions.keys()).some((key) => source.includes(key))) continue;
      const result = inspect(file, source, dir, constants);
      if (isRoute) {
        routes.push(
          ...routeRows(
            app,
            file,
            result.ast,
            result.gates.map((g) => ({ ...g, permissions: routeGrants(app, g) })),
            constants,
          ),
        );
      }
      calls += result.calls;
      gates.push(...result.gates);
      errors.push(...result.errors);
    }
    expect(calls).toBeGreaterThan(0);
    expect(gates).toHaveLength(calls);
    inventory(app, gates);
    const { expected, observed } = reviewRoutes(app, routes);
    expect(observed).toEqual(expected);
    const api = routes.filter((r) => r.route.startsWith('/api/')).length;
    const counts = { api, other: routes.length - api };
    const out = process.env.KITSTAK_ROLE_REPORT_DIR;
    if (out)
      writeFileSync(
        resolve(out, 'routes-' + app + '.json'),
        JSON.stringify({ app, source: 'static', counts, rows: routes }, null, 2) + '\n',
      );
    expect(errors).toEqual([]);
  },
  120_000,
);

it('discovers explicit route exports and rejects unreviewed handlers even on auth paths', () => {
  const { ast } = inspect(
    'route.ts',
    `
    export const { GET, POST } = factory();
    export function PATCH() {}
    export { handler as DELETE };
    export const HEAD = handler, OPTIONS = handler;
    const PUT = handler;
  `,
  );
  expect(exportedMethods(ast).map((m) => m.method)).toEqual([
    'GET',
    'POST',
    'PATCH',
    'DELETE',
    'HEAD',
    'OPTIONS',
  ]);
  expect(() => routeRows('portal', 'app/api/auth/new/route.ts', ast, [])).toThrow('Unclassified HTTP method');
  const known = inspect('route.ts', "export const GET = apiRoute(fn, {permission:'core.org.read'});");
  const rows = routeRows(
    'projects',
    'app/api/new/route.ts',
    known.ast,
    known.gates.map((g) => ({ ...g, permissions: routeGrants('projects', g) })),
  );
  const { expected, observed } = reviewRoutes('projects', rows);
  expect(expected).not.toContain(observed[0]);
});

it('requires analyzable route files and named exports, including outside /api', () => {
  for (const ext of ['js', 'jsx', 'tsx']) {
    expect(() => isRouteFile('app/example/route.' + ext)).toThrow('Unsupported route extension');
  }
  for (const source of [
    'export const POST = handler; export import GET = handlers.GET;',
    "export * from './other'",
    "export * as GET from './other'",
  ]) {
    expect(() => exportedMethods(inspect('route.ts', source).ast)).toThrow('Unsupported route export');
  }
  expect(exportedMethods(inspect('route.ts', 'export default function GET() {}').ast)).toEqual([]);
  const path = 'app/(app)/automation/route.ts';
  expect(isRouteFile(path)).toBe(true);
  expect(routeRows('wms', path, inspect(path, 'export function GET() {}').ast, [])[0].route).toBe(
    '/automation',
  );
});

it('pins resolved grants and refuses ambiguous permission constant overrides', () => {
  const path = 'app/api/new/route.ts';
  function signature(value: string) {
    const constants = permissionConstants('');
    const { ast, gates } = inspect(
      path,
      `const perm = { ${value} }; export const GET = defineRoute({permission: perm.view});`,
      '',
      constants,
    );
    const resolved = gates.map((g) => ({ ...g, permissions: routeGrants('wms', g) }));
    const rows = routeRows('wms', path, ast, resolved, constants);
    return reviewRoutes('wms', rows).observed[0];
  }
  const value = "view: 'settings.users.view'";
  const known = signature(value);
  expect(known).not.toMatch(/=> -$/);
  expect(signature(value + ', ...unknown')).toMatch(/=> -$/);
  expect(signature(value + ', [dynamic()]: other')).toMatch(/=> -$/);
  const changed = signature("view: 'settings.users.edit'");
  expect(changed).not.toMatch(/=> -$/);
  expect(changed).not.toBe(known);
});
