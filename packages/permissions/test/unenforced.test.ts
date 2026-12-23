/**
 * AZ-10: every action has a permission and the server checks it. The WMS catalog also holds keys
 * that no code names (AF-75): a role editor offers them, and clearing one restricts nothing. This
 * test pins that list in `src/apps/wms-unchecked.ts` (the role editor reads it) so it can only shrink:
 *
 *  - a catalog key that no WMS code names and that is not on the list fails here, so a new
 *    permission cannot ship without a check;
 *  - a key on the list that code now names fails here until it is taken off the list.
 *
 * "Names" means the key appears as a whole string literal in WMS source (server, routes, screens),
 * outside tests and outside the tenant migrations, which only grant keys to seeded roles. The catalog and the generated role tables live in packages and are not read. The
 * pinned keys are the mobile RF screens that do not exist yet, the barcode template keys and a few
 * single actions. Whether to build or remove each one is an owner decision (OR-70).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { PERMISSION_KEYS } from '../../db/src/wms-permission-catalog';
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

/** A screen hides a button on these, and no server code checks them (inline-role-checks.test.ts). */
const SCREEN_ONLY = ['inventory.purchase_orders.create_new_product', 'settings.products.label'];

it('pins the WMS permission keys that no code names, so the list can only shrink (AF-75)', () => {
  const named = namedInCode();
  // The scan must see real checks, or an empty scan would pin every key as unenforced.
  expect(named.has('fulfillment.shipment_orders.view')).toBe(true);
  const unnamed = PERMISSION_KEYS.filter((key) => !named.has(key)).sort();

  const list = [...pinned];
  expect(list, 'the pinned list is sorted and has no repeats').toEqual([...new Set(list)].sort());
  expect(
    unnamed.filter((key) => !list.includes(key)),
    'new permission keys that no WMS code checks: add the check, do not add the key to the list',
  ).toEqual([]);
  expect(
    list.filter((key) => !unnamed.includes(key)),
    'keys that code now names: add the server check and take them off src/apps/wms-unchecked.ts',
  ).toEqual(SCREEN_ONLY);
  expect(list.length).toBeLessThan(PERMISSION_KEYS.length / 4);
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
