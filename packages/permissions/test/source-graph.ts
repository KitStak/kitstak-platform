/**
 * A small call graph over the server source, for the tests that ask "does this action reach that code".
 * It parses each file with TypeScript, takes every top level function, class and constant as one unit, and follows
 * the names a unit uses through imports, re-exports and namespaces. It knows no types, so a method on a value it
 * cannot name (`provider.revoke()`) is not followed.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';

export const ROOT = join(import.meta.dirname, '../../..');

const SKIP =
  /(\.test\.tsx?|\.d\.ts)$|\/(node_modules|\.next|tests?|testing|drizzle|seed|scripts|e2e|__tests__)\/$/;

export interface Unit {
  /** Path from the repository root. */
  readonly file: string;
  readonly name: string;
  readonly node: ts.Node;
  readonly text: string;
  /** Names used in code (not in types): `name`, and `name.member` for a property of a name. */
  readonly uses: ReadonlySet<string>;
}

interface Source {
  readonly units: Map<string, Unit>;
  /** Local name to [module, exported name]; `*` is the whole module. */
  readonly imports: Map<string, readonly [string, string]>;
  /** [exported name or null for all, module, original name]. */
  readonly reexports: (readonly [string | null, string, string])[];
}

/** Every source file under a folder of the repository, tests and seeds left out. */
export function sourcesIn(folder: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = folder + '/' + entry.name;
    if (SKIP.test(path + (entry.isDirectory() ? '/' : ''))) continue;
    if (entry.isDirectory()) sourcesIn(path, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

type Exports = string | null | { readonly [condition: string]: Exports };
interface Package {
  readonly dir: string;
  readonly exports: Readonly<Record<string, Exports>>;
}

const packages: ReadonlyMap<string, Package> = (() => {
  const found = new Map<string, Package>();
  for (const base of ['packages', 'packages/platform'])
    for (const name of readdirSync(join(ROOT, base))) {
      const manifest = join(ROOT, base, name, 'package.json');
      if (!existsSync(manifest)) continue;
      const json = JSON.parse(readFileSync(manifest, 'utf8')) as Partial<Package> & { name: string };
      found.set(json.name, { dir: join(ROOT, base, name), exports: json.exports ?? {} });
    }
  return found;
})();

function target(entry: Exports | undefined): string | null {
  if (!entry || typeof entry === 'string') return entry ?? null;
  return target(entry.default ?? entry.import ?? Object.values(entry)[0]);
}

function inPackage(spec: string): string | null {
  const name = spec.split('/').slice(0, 2).join('/');
  const found = packages.get(name);
  if (!found) return null;
  const key = '.' + spec.slice(name.length);
  const exact = target(found.exports[key]);
  if (exact) return join(found.dir, exact);
  for (const [pattern, entry] of Object.entries(found.exports)) {
    const [before, after] = pattern.split('*');
    if (after === undefined || !key.startsWith(before!) || !key.endsWith(after)) continue;
    const path = target(entry)?.replaceAll('*', key.slice(before!.length, key.length - after.length));
    if (path) return join(found.dir, path);
  }
  return null;
}

function resolve(from: string, spec: string): string | null {
  const app = /^apps\/[^/]+\//.exec(from)?.[0];
  const base = spec.startsWith('.')
    ? join(ROOT, dirname(from), spec)
    : spec.startsWith('@/') && app
      ? join(ROOT, app, 'src', spec.slice(2))
      : inPackage(spec);
  if (!base) return null;
  const path = [base, base + '.ts', base + '.tsx', join(base, 'index.ts'), base.replace(/\.js$/, '.ts')].find(
    (candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate),
  );
  return path ? relative(ROOT, path).split(sep).join('/') : null;
}

function usesOf(node: ts.Node): Set<string> {
  const uses = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
    if (ts.isIdentifier(n)) {
      uses.add(n.text);
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n)
        uses.add(n.text + '.' + n.parent.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return uses;
}

const parsed = new Map<string, Source>();

function source(file: string): Source {
  const known = parsed.get(file);
  if (known) return known;
  const tree = ts.createSourceFile(
    file,
    readFileSync(join(ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const result: Source = { units: new Map(), imports: new Map(), reexports: [] };
  parsed.set(file, result);
  const add = (name: string, node: ts.Node): void => {
    result.units.set(name, { file, name, node, text: node.getText(tree), uses: usesOf(node) });
  };
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const from = (statement.moduleSpecifier as ts.StringLiteral).text;
      const { name, namedBindings } = statement.importClause;
      if (name) result.imports.set(name.text, [from, 'default']);
      if (namedBindings && ts.isNamespaceImport(namedBindings))
        result.imports.set(namedBindings.name.text, [from, '*']);
      if (namedBindings && ts.isNamedImports(namedBindings))
        for (const e of namedBindings.elements)
          result.imports.set(e.name.text, [from, (e.propertyName ?? e.name).text]);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      const from = (statement.moduleSpecifier as ts.StringLiteral).text;
      const clause = statement.exportClause;
      if (!clause) result.reexports.push([null, from, '*']);
      else if (ts.isNamespaceExport(clause)) result.imports.set(clause.name.text, [from, '*']);
      else
        for (const e of clause.elements)
          result.reexports.push([e.name.text, from, (e.propertyName ?? e.name).text]);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) add(declaration.name.text, declaration);
        else
          for (const e of declaration.name.elements)
            if (ts.isBindingElement(e) && ts.isIdentifier(e.name)) add(e.name.text, declaration);
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
      add(statement.name?.text ?? 'default', statement);
  }
  return result;
}

export function unitsOf(file: string): Unit[] {
  return [...source(file).units.values()];
}

const MAX_HOPS = 8;

/** The unit a name stands for in a file, through imports and re-exports. */
export function find(file: string, name: string, hops = 0): Unit | null {
  if (hops > MAX_HOPS) return null;
  const { units, imports, reexports } = source(file);
  const own = units.get(name);
  if (own) return own;
  const imported = imports.get(name);
  if (imported) {
    const path = imported[1] === '*' ? null : resolve(file, imported[0]);
    return path ? find(path, imported[1], hops + 1) : null;
  }
  for (const [exported, from, original] of reexports) {
    if (exported !== null && exported !== name) continue;
    const path = resolve(file, from);
    const unit = path && find(path, exported === null ? name : original, hops + 1);
    if (unit) return unit;
  }
  return null;
}

/** The file a namespace stands for (`import * as x`, or an imported `export * as x`). */
function namespace(file: string, name: string, hops = 0): string | null {
  if (hops > MAX_HOPS) return null;
  const { imports, reexports } = source(file);
  const imported = imports.get(name);
  if (imported) {
    const path = resolve(file, imported[0]);
    return path && imported[1] !== '*' ? namespace(path, imported[1], hops + 1) : path;
  }
  for (const [exported, from, original] of reexports) {
    if (exported !== null && exported !== name) continue;
    const path = resolve(file, from);
    const found = path && namespace(path, exported === null ? name : original, hops + 1);
    if (found) return found;
  }
  return null;
}

/** The units one unit uses. */
function used(unit: Unit): Unit[] {
  const out: Unit[] = [];
  for (const name of unit.uses) {
    const [head, member] = name.split('.');
    let next: Unit | null = null;
    if (member === undefined) next = find(unit.file, name);
    else {
      const file = namespace(unit.file, head!);
      if (file) next = find(file, member);
    }
    if (next && next !== unit) out.push(next);
  }
  return out;
}

/**
 * The shortest way from a unit to one that passes `test`, as names, or null. `enter` says which units to look into.
 */
export function wayTo(
  start: Unit,
  test: (unit: Unit) => boolean,
  enter: (unit: Unit) => boolean,
): readonly string[] | null {
  const seen = new Set([start]);
  const queue: (readonly [Unit, readonly string[]])[] = [[start, [start.name]]];
  for (const [unit, way] of queue) {
    if (test(unit)) return way;
    for (const next of used(unit)) {
      if (seen.has(next) || !enter(next)) continue;
      seen.add(next);
      queue.push([next, [...way, next.name]]);
    }
  }
  return null;
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)
    ? unwrap(node.expression)
    : node;
}

/** The value of a constant that holds an object literal. */
function objectAt(file: string, name: string): readonly [string, ts.ObjectLiteralExpression] | null {
  const unit = find(file, name);
  if (!unit || !ts.isVariableDeclaration(unit.node) || !unit.node.initializer) return null;
  const value = unwrap(unit.node.initializer);
  return ts.isObjectLiteralExpression(value) ? [unit.file, value] : null;
}

/** Every string an expression can give: a literal, a list, a constant, one key of a constant object, or all of them. */
export function stringsIn(file: string, expression: ts.Expression): string[] {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((e) => stringsIn(file, e));
  if (ts.isSpreadElement(node)) return stringsIn(file, node.expression);
  if (ts.isConditionalExpression(node))
    return [...stringsIn(file, node.whenTrue), ...stringsIn(file, node.whenFalse)];
  if (ts.isIdentifier(node)) {
    const unit = find(file, node.text);
    return unit && ts.isVariableDeclaration(unit.node) && unit.node.initializer
      ? stringsIn(unit.file, unit.node.initializer)
      : [];
  }
  const all = (name: string, key?: string): string[] => {
    const found = objectAt(file, name);
    if (!found) return [];
    return found[1].properties.flatMap((p) =>
      ts.isPropertyAssignment(p) &&
      (key === undefined || ((ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === key))
        ? stringsIn(found[0], p.initializer)
        : [],
    );
  };
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression))
    return all(node.expression.text, node.name.text);
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression))
    return all(node.expression.text);
  // `Object.values(PERMISSIONS)`
  if (ts.isCallExpression(node) && node.expression.getText() === 'Object.values') {
    const [of] = node.arguments;
    return of && ts.isIdentifier(of) ? all(of.text) : [];
  }
  return [];
}
