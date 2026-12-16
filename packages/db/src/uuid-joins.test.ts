import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// SQL parameters may be cast to UUID. Projected source columns must already
// be UUIDs by the time they reach a join predicate.
const root = fileURLToPath(new URL('../../../', import.meta.url));
// Existing journals are immutable. Check every new migration, including
// application-owned triggers added after the original architecture audit.
const firstMigration: Record<string, number> = {
  'packages/db': 40,
  'apps/crm': 12,
  'apps/wms': 15,
  'apps/projects': 12,
  'apps/pulse': 26,
  'apps/crew': 15,
  'apps/ledger': 24,
};

function queryFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
      return queryFiles(path);
    }
    if (!entry.isFile() || /\.(?:spec|test)\./.test(entry.name)) return [];
    if (/\.[cm]?[jt]sx?$/.test(entry.name)) return [path];
    const migration = relative(root, path)
      .split(sep)
      .join('/')
      .match(/^(.+)\/drizzle\/(\d+)_.*\.sql$/);
    if (migration && Number(migration[2]) >= (firstMigration[migration[1]!] ?? 0)) return [path];
    return [];
  });
}

function badJoin(source: string) {
  // Bound values can be cast, including parameters with property access.
  // Remove only those expressions before inspecting identifiers.
  const sql = source.replace(/\$\{[^{}`]*\}|\$\d+/g, '?');
  const clauses = sql.matchAll(
    /\bjoin\s+[^;`]*?\bon\s+([^;`]*?)(?=\b(?:where|join|order|limit|group|returning|set)\b|[;`]|$)/gi,
  );
  for (const [, predicate] of clauses) {
    if (
      predicate &&
      /(?:[\w"]+(?:\s*\.\s*[\w"]+)*\s*\)?\s*(?:::\s*text\s*)?::\s*uuid\b|\bcast\s*\(\s*[\w".]+\s+as\s+uuid\b)/i.test(
        predicate,
      )
    )
      return true;
  }
  return false;
}

it('detects column casts but permits bound UUID parameters', () => {
  expect(badJoin('join jobs j on j.id = l.target_id::uuid')).toBe(true);
  expect(badJoin('JOIN jobs j ON j.id = CAST(l.target_id AS UUID)')).toBe(true);
  expect(badJoin('join jobs j on j.id = ("l"."target_id")::uuid')).toBe(true);
  expect(badJoin('join jobs j on j.id = target_id::text::uuid')).toBe(true);
  expect(badJoin('join jobs j on j.id = ${item.id}::uuid')).toBe(false);
  expect(badJoin('join jobs j on j.id = l.target_uuid and j.org_id=$1::uuid')).toBe(false);
});

it('uses typed links for joins across applications and shared packages', () => {
  const files = ['apps', 'packages'].flatMap((tree) => queryFiles(join(root, tree)));
  const violations = files
    .filter((path) => badJoin(readFileSync(path, 'utf8')))
    .map((path) => relative(root, path));
  expect(violations).toEqual([]);
}, 30000);
