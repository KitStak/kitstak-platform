import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isProductionDatabaseUrl,
  isProductionSeedTarget,
  MIN_PRODUCTION_SEED_PASSWORD_LENGTH,
  PRODUCTION_SUPABASE_REF,
  REPOSITORY_SEED_PASSWORDS,
  resolveSeedPassword,
} from './seed-target';
import { parseSeededAccounts, seededAccountsInFix } from './seeded-accounts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DEMO = 'Demo-Constant-2026!';
const OWN = 'an-operator-chosen-password';
const prodUrl = `postgres://postgres.${PRODUCTION_SUPABASE_REF}:x@aws-1-us-west-1.pooler.supabase.com:5432/postgres`;
const localUrl = 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';

describe('isProductionSeedTarget (F-144)', () => {
  it('is false for a local or CI database', () => {
    expect(isProductionSeedTarget({})).toBe(false);
    expect(isProductionSeedTarget({ NODE_ENV: 'development', DATABASE_URL: localUrl })).toBe(false);
    expect(isProductionSeedTarget({ NODE_ENV: 'test', VERCEL_ENV: 'preview' })).toBe(false);
  });

  it('is true for a production process', () => {
    expect(isProductionSeedTarget({ NODE_ENV: 'production' })).toBe(true);
    expect(isProductionSeedTarget({ NODE_ENV: 'development', VERCEL_ENV: 'production' })).toBe(true);
  });

  it('is true for a workstation whose database address names production, whatever NODE_ENV says', () => {
    for (const key of ['DATABASE_URL', 'DIRECT_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL']) {
      expect(isProductionSeedTarget({ [key]: prodUrl })).toBe(true);
      expect(
        isProductionSeedTarget({ NODE_ENV: 'development', DATABASE_URL: localUrl, [key]: prodUrl }),
      ).toBe(true);
    }
  });

  it('knows the same production project as deploy/with-prod-db.mjs', () => {
    const script = readFileSync(path.join(REPO_ROOT, 'deploy/with-prod-db.mjs'), 'utf8');
    expect(/const SUPABASE_REF = '([a-z0-9]+)';/.exec(script)?.[1]).toBe(PRODUCTION_SUPABASE_REF);
  });
});

describe('the WMS identity migration (F-144)', () => {
  // It copies old password hashes over newer ones and removes sign in blocks, so a second run on
  // production would undo the F-144 data fix. The host is not real: the refusal comes first.
  it('refuses the production database, passed as an argument or in the environment', () => {
    const url = `postgres://postgres.${PRODUCTION_SUPABASE_REF}:x@db.invalid:5432/postgres`;
    const run = (args: string[], env: Record<string, string>) =>
      spawnSync('pnpm', ['exec', 'tsx', 'scripts/migrate-wms-identity.ts', ...args], {
        cwd: path.join(REPO_ROOT, 'packages/db'),
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', DIRECT_URL: '', ...env },
      });
    for (const result of [run([url], {}), run([], { DIRECT_URL: url })]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/never runs on production/);
    }
    expect(isProductionDatabaseUrl(url)).toBe(true);
    expect(isProductionDatabaseUrl(localUrl)).toBe(false);
  }, 60_000);
});

describe('resolveSeedPassword (F-144)', () => {
  it('gives a local database the demo constant, or the operator password when one is passed', () => {
    expect(resolveSeedPassword({ given: undefined, devDefault: DEMO }, {})).toBe(DEMO);
    expect(resolveSeedPassword({ given: '', devDefault: DEMO }, {})).toBe(DEMO);
    expect(resolveSeedPassword({ given: 'short', devDefault: DEMO }, {})).toBe('short');
  });

  it.each([
    ['NODE_ENV', { NODE_ENV: 'production' }],
    ['VERCEL_ENV', { VERCEL_ENV: 'production' }],
    ['the database address', { NODE_ENV: 'development', DATABASE_URL: prodUrl }],
  ])('never gives production the demo constant (%s)', (_name, env) => {
    expect(() => resolveSeedPassword({ given: undefined, devDefault: DEMO }, env)).toThrow(/Refusing/);
    expect(() => resolveSeedPassword({ given: '', devDefault: DEMO }, env)).toThrow(/Refusing/);
    expect(() => resolveSeedPassword({ given: DEMO, devDefault: DEMO }, env)).toThrow(/constant/);
    // Nor the constant of another app's seed.
    for (const constant of REPOSITORY_SEED_PASSWORDS) {
      expect(() => resolveSeedPassword({ given: constant, devDefault: DEMO }, env)).toThrow(/constant/);
    }
    expect(() =>
      resolveSeedPassword(
        { given: 'x'.repeat(MIN_PRODUCTION_SEED_PASSWORD_LENGTH - 1), devDefault: DEMO },
        env,
      ),
    ).toThrow(/characters/);
    expect(resolveSeedPassword({ given: OWN, devDefault: DEMO }, env)).toBe(OWN);
  });
});

/** Every non test source file under a directory. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [full] : [];
  });
}

describe('every seed that writes a password asks resolveSeedPassword (F-144)', () => {
  const apps = readdirSync(path.join(REPO_ROOT, 'apps'));
  const seedFiles = apps.flatMap((app) => {
    const dir = path.join(REPO_ROOT, 'apps', app, 'src/server/db/seed');
    try {
      return sourceFiles(dir);
    } catch {
      return [];
    }
  });

  it('lists every demo password constant of the seeds as refused in production', () => {
    const constants = seedFiles.flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/const \w*PASSWORD\w* = '([^']+)'/g)].map((match) => match[1]!),
    );
    // The Projects and Pulse READMEs and browser tests hold a third one that no seed writes.
    const elsewhere = 'KitStak-Demo-2026!';
    expect(readFileSync(path.join(REPO_ROOT, 'apps/pulse/README.md'), 'utf8')).toContain(elsewhere);
    expect([...new Set([...constants, elsewhere])].sort()).toEqual([...REPOSITORY_SEED_PASSWORDS].sort());
  });

  it('finds the seeds', () => {
    expect(seedFiles.length).toBeGreaterThan(20);
  });

  it('has no seed file that hashes a password without it', () => {
    const hashing = seedFiles.filter((file) => /\bhashPassword\(/.test(readFileSync(file, 'utf8')));
    expect(hashing.map((file) => path.relative(REPO_ROOT, file)).sort()).toEqual([
      'apps/crew/src/server/db/seed/small-org-setup.ts',
      'apps/crm/src/server/db/seed/index.ts',
      'apps/ledger/src/server/db/seed/ledger-only-org.ts',
      'apps/pulse/src/server/db/seed/context.ts',
      'apps/wms/src/server/db/seed/access.ts',
      'apps/wms/src/server/db/seed/snapshot-password.ts',
    ]);
    for (const file of hashing) {
      const text = readFileSync(file, 'utf8');
      // The two WMS files hash what their caller resolved: runSeed and the bootstrap route.
      if (file.includes(`${path.sep}wms${path.sep}`)) continue;
      expect(text, file).toMatch(/hashPassword\(\s*resolveSeedPassword\(/);
      expect(text.match(/\bhashPassword\(/g), file).toHaveLength(1);
    }
    const runSeed = readFileSync(path.join(REPO_ROOT, 'apps/wms/src/server/db/seed/index.ts'), 'utf8');
    expect(runSeed).toMatch(
      /resolveSeedPassword\(\{ given: opts\.password, devDefault: DEFAULT_SEED_PASSWORD \}\)/,
    );
    expect(runSeed).not.toMatch(/\?\? DEFAULT_SEED_PASSWORD/);
    expect(runSeed.indexOf('resolveSeedPassword(')).toBeLessThan(runSeed.indexOf('await wipeAllRows(db)'));
  });
});

describe('the F-144 seeded account list', () => {
  it('reads every row between the markers and stops on a row it cannot read', () => {
    const rows = parseSeededAccounts(
      "x\n-- f144:seeded:start\n  ('a@b.example', 'Ann B', 'org-one', 'crm'),\n  ('c@d.io', 'Cy D', 'org-two', 'wms')\n-- f144:seeded:end\n;",
    );
    expect(rows).toEqual([
      { email: 'a@b.example', name: 'Ann B', orgSlug: 'org-one', source: 'crm' },
      { email: 'c@d.io', name: 'Cy D', orgSlug: 'org-two', source: 'wms' },
    ]);
    expect(() => parseSeededAccounts('-- f144:seeded:start\n  (oops)\n-- f144:seeded:end')).toThrow(
      /Cannot read/,
    );
    expect(() => parseSeededAccounts('no markers')).toThrow(/markers/);
  });

  it('holds lower case addresses once each, from the apps whose seeds are pinned to it', () => {
    const rows = seededAccountsInFix();
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.email)).size).toBe(rows.length);
    for (const row of rows) expect(row.email).toBe(row.email.trim().toLowerCase());
    // One pinned test per source: apps/<source>/.../seeded-accounts.pinned.test.ts.
    expect([...new Set(rows.map((row) => row.source))].sort()).toEqual(['crew', 'crm', 'ledger', 'wms']);
    for (const source of ['crew', 'crm', 'ledger', 'wms']) {
      const dir = path.join(REPO_ROOT, 'apps', source);
      const pinned = [
        ...sourceFilesWithTests(path.join(dir, 'src')),
        ...sourceFilesWithTests(path.join(dir, 'tests')),
      ];
      expect(
        pinned.some((file) => file.endsWith('seeded-accounts.pinned.test.ts')),
        source,
      ).toBe(true);
    }
  });
});

function sourceFilesWithTests(dir: string): string[] {
  try {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (name === 'node_modules') return [];
      return statSync(full).isDirectory() ? sourceFilesWithTests(full) : [full];
    });
  } catch {
    return [];
  }
}
