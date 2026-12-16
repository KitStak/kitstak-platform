// T-08 §6.4. This inventory describes source declarations only. HTTP outcomes
// require a separate fixture, authenticated request and response for each side.
import ts from 'typescript';
import { fromToday } from '../src';
import exceptions from './route-exceptions.json';
import methods from './route-methods.json';

const verbs = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
type Gate = { line: number; operation: string; wrapper: string; expression: string; permissions: string[] };
type Export = { method: string; node: ts.Node; value?: ts.Expression; destructured?: boolean };

export function isRouteFile(path: string) {
  if (!path.startsWith('app/') || !/\/route\.[jt]sx?$/.test(path)) return false;
  if (!path.endsWith('.ts')) throw Error('Unsupported route extension in ' + path);
  return true;
}

export function exportedMethods(ast: ts.SourceFile) {
  const found: Export[] = [];
  function add(method: string, node: ts.Node, value?: ts.Expression, destructured = false) {
    if (verbs.has(method)) found.push({ method, node, value, destructured });
  }
  for (const stmt of ast.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      if (!stmt.exportClause || !ts.isNamedExports(stmt.exportClause))
        throw Error('Unsupported route export in ' + ast.fileName);
      for (const spec of stmt.exportClause.elements) if (!spec.isTypeOnly) add(spec.name.text, spec);
      continue;
    }
    if (
      !ts.canHaveModifiers(stmt) ||
      !ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    if (ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) continue;
    if (ts.isImportEqualsDeclaration(stmt) && !stmt.isTypeOnly)
      throw Error('Unsupported route export in ' + ast.fileName);
    if (ts.isFunctionDeclaration(stmt) && stmt.name) add(stmt.name.text, stmt);
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) add(d.name.text, d, d.initializer);
        else
          for (const binding of d.name.elements) {
            if (!ts.isBindingElement(binding) || !ts.isIdentifier(binding.name))
              throw Error('Unsupported route binding in ' + ast.fileName);
            add(binding.name.text, d, d.initializer, true);
          }
      }
    }
  }
  return found;
}

// The two Projects format dispatchers return named apiRoute/fileRoute handlers.
// Follow actual return expressions, not every wrapper in the file.
function delegates(fn: ts.FunctionDeclaration, gates: Gate[]) {
  const result: Gate[] = [];
  function walk(node: ts.Node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      let expr = node.expression;
      while (expr && (ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr))) expr = expr.expression;
      const name =
        expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) ? expr.expression.text : '';
      const gate = gates.find((g) => g.operation === name && ['apiRoute', 'fileRoute'].includes(g.wrapper));
      if (!name || !gate) throw Error('Unclassified project route branch in ' + fn.getSourceFile().fileName);
      result.push(gate);
    }
    ts.forEachChild(node, walk);
  }
  if (fn.body) walk(fn.body);
  return result.sort((a, b) => a.line - b.line);
}

export function routeRows(
  app: string,
  path: string,
  ast: ts.SourceFile,
  gates: Gate[],
  constants?: (expr: ts.Expression, key?: string) => string[],
) {
  const route = path.slice('app'.length, -'/route.ts'.length).replace(/\/\([^/]+\)(?=\/|$)/g, '') || '/';
  const file = 'apps/' + app + '/src/' + path;
  const lineOf = (node: ts.Node) => ast.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const handlers = exportedMethods(ast);
  if (!handlers.length) throw Error('No explicit HTTP methods in ' + file);
  return handlers.map(({ method, node, value, destructured }) => {
    const key = app + ' ' + method + ' ' + route;
    const meta = { file, route, method, line: lineOf(node) };
    const call = value && ts.isCallExpression(value) ? value : undefined;
    const name = call?.expression.getText();
    const operation = ts.isVariableDeclaration(node) ? node.name.getText() : '';
    const bindings = call
      ? gates.filter((g) => g.line === lineOf(call) && g.wrapper === name && g.operation === operation)
      : [];
    if (bindings.length === 1)
      return { ...meta, category: destructured ? 'delegated' : 'direct', gate: bindings };
    if (app === 'projects' && ts.isFunctionDeclaration(node) && method === 'GET' && gates.length) {
      const gate = delegates(node, gates);
      if (gate.length) return { ...meta, category: 'delegated', gate };
    }
    if (app === 'wms' && name === 'reportListRoute' && call && constants) {
      const definition = call.arguments[0];
      if (!definition) throw Error('Missing report definition for ' + key);
      const literals = constants(definition, 'permission');
      const permissions = literals.flatMap((k) => fromToday('wms', k));
      if (literals.length !== 1 || !permissions.length) throw Error('Unknown report permission for ' + key);
      return {
        ...meta,
        category: 'report',
        gate: [
          {
            line: lineOf(call),
            operation: definition.getText(),
            wrapper: name,
            expression: literals[0],
            permissions,
          },
        ],
      };
    }
    const special = (exceptions as Record<string, string[]>)[key];
    if (!special?.[0]?.trim() || !special[1]?.trim()) throw Error('Unclassified HTTP method ' + key);
    return { ...meta, category: special[0], gate: special[1] };
  });
}

export type RouteRow = ReturnType<typeof routeRows>[number];

// Compare exact method/path and gate signatures. No prefix or route category
// grants coverage to a new method. Removing a reviewed method also fails.
export function reviewRoutes(app: string, rows: RouteRow[]) {
  const reviewed = (methods as Record<string, string[]>)[app] ?? [];
  const expected = [
    ...reviewed,
    ...Object.keys(exceptions)
      .filter((k) => k.startsWith(app + ' '))
      .map((k) => k.slice(app.length + 1)),
  ];
  const observed = rows.map(({ method, route, category, gate }) => {
    const key = method + ' ' + route;
    if (typeof gate === 'string') return key;
    const signature = gate
      .map((g) =>
        [g.wrapper, ...(category === 'report' ? [g.operation] : []), g.expression.replace(/\s+/g, ' ')].join(
          ' ',
        ),
      )
      .join(' | ');
    const permissions = gate.map((g) => g.permissions.join(',') || '-').join(' | ');
    return key + ' ' + category + ' ' + signature + ' => ' + permissions;
  });
  return { expected: expected.sort(), observed: observed.sort() };
}
