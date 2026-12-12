/**
 * One owner for the list of licensable apps (AF-14, T-07). The `core.entitlements.module` check is
 * defined by core migration 0021 (`entitlements_module_known`) and nowhere else from now on:
 *  - its list equals `ENTITLEMENT_MODULES` (and so `MODULES` in @kitstak/entitlements, by type);
 *  - the drizzle mirror in src/schema/core/billing.ts says the same;
 *  - no migration other than the shipped ones adds a module check, and only the owner adds the new name.
 * The database half (what a full migration run leaves) is in entitlement-module-check.db.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENTITLEMENT_MODULES } from './schema/core/billing';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Every migration folder of every runner. */
const MIGRATION_DIRS = [
  'packages/db/drizzle',
  ...readdirSync(path.join(repo, 'apps'))
    .map((app) => `apps/${app}/drizzle`)
    .filter((dir) => {
      try {
        return readdirSync(path.join(repo, dir)).some((file) => file.endsWith('.sql'));
      } catch {
        return false;
      }
    }),
];

/** The migrations that shipped with a module check before 0021. Frozen: never add to this list. */
const SHIPPED_MODULE_CHECKS = new Set([
  'apps/crm/drizzle/0005_core_entitlements.sql',
  'apps/crew/drizzle/0004_crew_launch.sql',
  'apps/ledger/drizzle/0005_ledger_launch.sql',
  'apps/projects/drizzle/0000_pm_init.sql',
  'apps/pulse/drizzle/0000_pulse_init.sql',
  'apps/wms/drizzle/0010_core_entitlements.sql',
  'packages/db/drizzle/0000_core_init.sql',
  'packages/db/drizzle/0004_core_projects_module.sql',
  'packages/db/drizzle/0006_core_pulse_module.sql',
  'packages/db/drizzle/0007_core_billing.sql',
  'packages/db/drizzle/0015_core_crew_ledger_modules.sql',
]);

const OWNER = 'packages/db/drizzle/0021_core_entitlement_module_owner.sql';

/** A check on the module column: `"module" IN (...)` inside a CONSTRAINT or CHECK. */
const MODULE_CHECK = /CHECK\s*\(\s*"?module"?\s+IN\s*\(([^)]*)\)/gi;

function sqlFiles(): { file: string; text: string }[] {
  return MIGRATION_DIRS.flatMap((dir) =>
    readdirSync(path.join(repo, dir))
      .filter((file) => file.endsWith('.sql'))
      .map((file) => ({ file: `${dir}/${file}`, text: readFileSync(path.join(repo, dir, file), 'utf8') })),
  );
}

function listIn(text: string): string[] {
  return text.split(',').map((value) => value.trim().replace(/^'|'$/g, ''));
}

describe('the module check has one owner', () => {
  it('only the shipped migrations and the owner define a module check', () => {
    const defining = sqlFiles()
      .filter(({ text }) => new RegExp(MODULE_CHECK.source, 'i').test(text))
      .map(({ file }) => file);
    expect(defining.filter((file) => file !== OWNER && !SHIPPED_MODULE_CHECKS.has(file))).toEqual([]);
    expect(defining).toContain(OWNER);
  });

  it('only the owner adds entitlements_module_known, with the list of ENTITLEMENT_MODULES', () => {
    const adding = sqlFiles().filter(({ text }) =>
      /ADD\s+CONSTRAINT\s+"?entitlements_module_known"?/i.test(text),
    );
    expect(adding.map(({ file }) => file)).toEqual([OWNER]);
    const lists = [...adding[0]!.text.matchAll(MODULE_CHECK)].map((match) => listIn(match[1]!));
    expect(lists).toEqual([[...ENTITLEMENT_MODULES]]);
  });

  it('the drizzle mirror names the owner and the same list', () => {
    const schema = readFileSync(path.join(repo, 'packages/db/src/schema/core/billing.ts'), 'utf8');
    const block = /'entitlements_module_known',\s*sql`\$\{t\.module\} IN \(([^)]*)\)`/.exec(schema);
    expect(block, 'billing.ts declares entitlements_module_known').not.toBeNull();
    expect(listIn(block![1]!)).toEqual([...ENTITLEMENT_MODULES]);
    expect(schema).not.toMatch(/'entitlements_module_check'/);
  });

  it('Crew and Ledger, which migrate last, drop the old name a fresh database gets back', () => {
    for (const file of [
      'apps/crew/drizzle/0013_crew_module_check_owner.sql',
      'apps/ledger/drizzle/0019_ledger_module_check_owner.sql',
    ]) {
      const text = readFileSync(path.join(repo, file), 'utf8');
      expect(text, file).toMatch(/DROP CONSTRAINT IF EXISTS "entitlements_module_check"/);
      expect(text, file).not.toMatch(/ADD CONSTRAINT/i);
    }
  });
});
