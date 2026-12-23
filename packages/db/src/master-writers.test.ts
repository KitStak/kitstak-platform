/** T-10. Compare application DML, including aliased schema imports, with Core's registry. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (name: string) => readFileSync(resolve(root, name), 'utf8');
const tables = [
  'customers',
  'items',
  'vendors',
  'contacts',
  'people',
  'facilities',
  'addresses',
  // ME-10 to ME-12: services, departments and documents are kinds of one Core catalog.
  'catalog_entries',
  'catalog_history',
  'catalog_bindings',
];
/** A Drizzle export is camel case where the table name has an underscore. */
const tableOfExport = (name: string) => name.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase());
const dml =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?|copy)\s+(?:only\s+)?"?core"?\s*\.\s*"?([\w]+)"?/gi;

/** Track actual imports so a CRM board item or a Crew person is not mistaken for a Core table. */
function writers(file: string, source: string) {
  const found = new Set<string>();
  for (const match of source.matchAll(dml)) {
    const table = match[1]!.toLowerCase();
    if (tables.includes(table)) found.add(table);
  }
  if (!/\.(insert|update|delete)\s*\(|\$\{/.test(source) || !/(?:@kitstak\/db|schema\/core)/.test(source))
    return found;
  const aliases = new Map<string, string>();
  const namespaces = new Set<string>();
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  for (const node of parsed.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const path = node.moduleSpecifier.text;
    if (!/^@kitstak\/db(?:\/schema)?$|\/schema\/core\//.test(path)) continue;
    const binding = node.importClause?.namedBindings;
    if (!binding) continue;
    if (ts.isNamespaceImport(binding)) namespaces.add(binding.name.text);
    else
      for (const el of binding.elements) {
        const name = tableOfExport((el.propertyName ?? el.name).text);
        if (tables.includes(name)) aliases.set(el.name.text, name);
      }
  }
  function tableOf(expr: ts.Expression): string | undefined {
    if (ts.isIdentifier(expr)) return aliases.get(expr.text);
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      namespaces.has(expr.expression.text) &&
      tables.includes(tableOfExport(expr.name.text))
    )
      return tableOfExport(expr.name.text);
    return undefined;
  }
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const table = tableOf(node.initializer);
      if (table) aliases.set(node.name.text, table);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ['insert', 'update', 'delete'].includes(node.expression.name.text) &&
      node.arguments[0]
    ) {
      const table = tableOf(node.arguments[0]);
      if (table) found.add(table);
    }
    if (ts.isTemplateExpression(node)) {
      let preceding = node.head.text;
      for (const span of node.templateSpans) {
        const table = tableOf(span.expression);
        if (
          table &&
          /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s*$/i.test(preceding)
        )
          found.add(table);
        preceding = span.literal.text;
      }
    }
    ts.forEachChild(node, visit);
  }
  if (aliases.size || namespaces.size) visit(parsed);
  return found;
}

describe('canonical writers', () => {
  it('recognizes raw SQL, aliased tables, schema namespaces and template interpolation without matching app extensions', () => {
    expect(
      [
        ...writers(
          'fixture.ts',
          [
            "import {customers as master, vendors} from '@kitstak/db/schema';",
            "import * as core from '@kitstak/db/schema';",
            'const clients = master; tx.update(clients); tx.insert(core.items); tx.delete(s.people);',
            'sql`delete from ${vendors}`;',
            'sql`UPDATE "core"."contacts" SET display_name = 1`;',
            "import {catalogEntries} from '@kitstak/db/schema';",
            'tx.update(catalogEntries); tx.delete(core.catalogBindings);',
            'sql`insert into core.catalog_history(org_id) values (1)`;',
          ].join('\n'),
        ),
      ].sort(),
    ).toEqual([
      'catalog_bindings',
      'catalog_entries',
      'catalog_history',
      'contacts',
      'customers',
      'items',
      'vendors',
    ]);
  });
  it('requires an approved Core writer for each canonical table', () => {
    const expected = new Map<string, Set<string>>();
    for (const line of read('docs/architecture/ENTITY_REGISTRY.md').split('\n')) {
      const [, table, owner, adapters] = line.split('|').map((c) => c.trim());
      if (!table || !tables.includes(table)) continue;
      expect(owner).toBe('Core');
      expect(expected.has(table)).toBe(false);
      expected.set(
        table,
        new Set(adapters!.split(', ').map((a) => (a.startsWith('core.') ? a : 'packages/db/src/' + a))),
      );
    }
    expect([...expected.keys()].sort()).toEqual([...tables].sort());
    const seen = new Map(tables.map((table) => [table, new Set<string>()]));
    const files = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps', 'packages', 'tools'],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    ).split('\0');
    for (const file of files) {
      if (
        !/\.(?:[cm]?[jt]sx?|sql)$/.test(file) ||
        /\.(?:test|spec)\.|\/(?:tests|__tests__|e2e|__fixtures__)\//.test(file)
      )
        continue;
      const source = read(file);
      // Immutable one-time WMS bootstrap, shipped before the canonical adapters.
      if (file === 'apps/wms/drizzle/0009_core_business_sync.sql') {
        expect(createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex')).toBe(
          '4f67c1e3959ef9c9ed5cbbfec3bcdac4cc0306ec0d914e7666c06a40342489e5',
        );
        continue;
      }

      if (file.startsWith('packages/db/drizzle/') && file.endsWith('.sql')) {
        // Historical definitions remain checked when replaced by a later migration.
        for (const part of source.split(/(?=create\s+(?:or\s+replace\s+)?function\s+)/i)) {
          const fn = part.match(/^create\s+(?:or\s+replace\s+)?function\s+(core\.\w+)/i)?.[1];
          for (const table of writers(file, part)) seen.get(table)!.add(fn ?? file);
        }
      } else {
        for (const table of writers(file, source)) seen.get(table)!.add(file);
      }
    }
    for (const table of tables) expect.soft(seen.get(table), table).toEqual(expected.get(table));
  }, 120_000);
});
