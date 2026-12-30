/**
 * AZ-10: every action has a permission and the server checks it. The WMS catalog once held keys that no code
 * names (AF-75): a role editor offered them, and clearing one restricted nothing. The 74 that nothing read were
 * removed (OR-109). The two that only a screen reads, to hide a button, stay in `src/apps/wms-unchecked.ts`, and
 * the role editor marks them. This test keeps it that way:
 *
 *  - a catalog key that no WMS code names fails here, so a new permission cannot ship without a check;
 *  - a removed key never comes back, because an old role would hold it without anyone having granted it.
 *
 * "Names" means the key appears as a whole string literal in WMS source (server, routes, screens),
 * outside tests and outside the tenant migrations, which only grant keys to seeded roles. The catalog and the
 * generated role tables live in packages and are not read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { PERMISSION_KEYS } from '../../db/src/wms-permission-catalog';
import { RETIRED_WMS_PERMISSIONS } from '../../db/src/wms-retired-permissions';
import { PERMISSIONS } from '../src';
import { UNCHECKED_WMS_KEYS as pinned } from '../src/apps/wms-unchecked';

const root = join(import.meta.dirname, '../../..');
// `server/tenancy/migrations.ts` grants keys to seeded roles in SQL. A grant is not a check.
const SKIP =
  /(\.test\.tsx?|\.d\.ts)$|\/(node_modules|\.next|tests|drizzle|golden)\/|\/server\/tenancy\/migrations\.ts$/;

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (SKIP.test(path + (entry.isDirectory() ? '/' : ''))) continue;
    if (entry.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/** Every dotted string literal in WMS source: the candidates for a permission key. */
function namedInCode(): Set<string> {
  const named = new Set<string>();
  for (const file of sources(join(root, 'apps/wms/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/['"`]([a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+)['"`]/g)) named.add(match[1]);
  }
  return named;
}

it('has no WMS permission key that no code names (AF-75)', () => {
  const named = namedInCode();
  // The scan must see real checks, or an empty scan would report nothing.
  expect(named.has('fulfillment.shipment_orders.view')).toBe(true);
  expect(
    PERMISSION_KEYS.filter((key) => !named.has(key)),
    'permission keys that no WMS code checks: add the check, or leave the key out of the catalog',
  ).toEqual([]);
  // A screen hides a button on these two, and no server code checks them (inline-role-checks.test.ts).
  expect(pinned).toEqual(['inventory.purchase_orders.create_new_product', 'settings.products.label']);
});

it('never brings a removed WMS key back (OR-109)', () => {
  expect(RETIRED_WMS_PERMISSIONS).toHaveLength(74);
  expect(new Set(RETIRED_WMS_PERMISSIONS).size).toBe(74);
  const live = new Set([
    ...PERMISSION_KEYS,
    ...PERMISSIONS.flatMap((def) => def.today).map((name) => name.replace(/^wms /, '')),
  ]);
  expect(RETIRED_WMS_PERMISSIONS.filter((key) => live.has(key))).toEqual([]);
  // A retired key that code still named would be a check nobody can pass.
  const named = namedInCode();
  expect(RETIRED_WMS_PERMISSIONS.filter((key) => named.has(key))).toEqual([]);
});

it('reads only files under the WMS source tree', () => {
  const files = sources(join(root, 'apps/wms/src')).map((file) => relative(root, file));
  expect(files.length).toBeGreaterThan(500);
  expect(files.every((file) => file.startsWith('apps/wms/src/'))).toBe(true);
  expect(files.some((file) => /\.test\.tsx?$/.test(file))).toBe(false);
});

it('marks the same WMS keys unchecked in the registry as the list the role editor reads (PR-11)', () => {
  const registry = PERMISSIONS.filter((def) => def.unchecked)
    .flatMap((def) => def.today)
    .filter((name) => name.startsWith('wms '))
    .map((name) => name.slice(4))
    .sort();
  expect(registry).toEqual([...pinned]);
});
