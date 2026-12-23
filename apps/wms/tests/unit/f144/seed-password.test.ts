/**
 * F-144: no WMS path may write the demo password from the repository to production.
 *  - `runSeed` refuses before it wipes anything, for a production process and for a workstation
 *    whose DATABASE_URL names the production database.
 *  - the hosted snapshot restore replaces the snapshot's password hashes (made with a demo
 *    password on the machine that built it) with the hash of the operator's own password.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTION_SUPABASE_REF } from '@kitstak/db/seed-target';
import type { AppDb } from '@/server/api/db';
import { verifyPassword } from '@/server/auth/password';
import type { DataSnapshot } from '@/server/db/restore-snapshot';
import { DEFAULT_SEED_PASSWORD } from '@/server/db/seed/access';
import { runSeed } from '@/server/db/seed/index';
import { isRuntimeInstalled } from '@/server/db/seed/runtime';
import { withSnapshotPassword } from '@/server/db/seed/snapshot-password';
import type { FileStore } from '@/server/files';

const OWN = 'an-operator-chosen-password';
/** Any use of the database fails the test: the refusal must come before the wipe. */
const untouchable = new Proxy(
  {},
  {
    get: (_target, key) => {
      throw new Error(`runSeed touched the database (${String(key)}) before refusing`);
    },
  },
) as AppDb;
const files = {} as FileStore;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('runSeed never writes the repository password to production', () => {
  it.each([
    ['NODE_ENV is production', { NODE_ENV: 'production' }],
    ['VERCEL_ENV is production', { VERCEL_ENV: 'production' }],
    [
      'DATABASE_URL names the production database and NODE_ENV is unset',
      {
        NODE_ENV: '',
        DATABASE_URL: `postgres://postgres.${PRODUCTION_SUPABASE_REF}:x@db.invalid:5432/postgres`,
      },
    ],
  ])('refuses when %s', async (_name, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await expect(runSeed(untouchable, { files })).rejects.toThrow(/Refusing to seed production/);
    await expect(runSeed(untouchable, { files, password: DEFAULT_SEED_PASSWORD })).rejects.toThrow(
      /constant in the repository/,
    );
    await expect(runSeed(untouchable, { files, password: 'short' })).rejects.toThrow(/characters/);
    expect(isRuntimeInstalled()).toBe(false);
  });

  it('gets past the password check in production with a password of the operator', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(runSeed(untouchable, { files, password: OWN })).rejects.toThrow(/touched the database/);
    expect(isRuntimeInstalled()).toBe(false);
  });
});

describe('the WMS scripts that drop or fill the database', () => {
  // `pnpm db:reset` drops every object first, so the seed's own refusal would come too late. The host
  // is not real: the refusal comes before a connection.
  it.each(['db-reset.ts', 'seed-labor-history.ts'])(
    '%s refuses the production database when NODE_ENV is not production',
    (script) => {
      const url = `postgres://postgres.${PRODUCTION_SUPABASE_REF}:x@db.invalid:5432/postgres`;
      const result = spawnSync('pnpm', ['exec', 'tsx', `scripts/${script}`], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'test', ALLOW_PROD_SEED: '', DATABASE_URL: url, DIRECT_URL: url },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Refusing to (reset|write)/);
    },
    60_000,
  );
});

describe('withSnapshotPassword', () => {
  const snapshot: DataSnapshot = {
    tables: [
      { name: 'clients', rows: [{ id: 'c1', password_hash: 'not a user' }] },
      {
        name: 'users',
        rows: [
          { id: 'u1', email: 'a@kitstak.io', password_hash: 'old-1' },
          { id: 'u2', email: 'b@kitstak.io', password_hash: 'old-2' },
        ],
      },
    ],
  };

  it('gives every user the hash of the new password and changes nothing else', () => {
    const next = withSnapshotPassword(snapshot, OWN);
    expect(next.tables[0]).toEqual(snapshot.tables[0]);
    const users = next.tables[1]!.rows;
    expect(users.map((row) => ({ id: row.id, email: row.email }))).toEqual([
      { id: 'u1', email: 'a@kitstak.io' },
      { id: 'u2', email: 'b@kitstak.io' },
    ]);
    for (const row of users) {
      expect(verifyPassword(OWN, String(row.password_hash))).toBe(true);
      expect(verifyPassword(DEFAULT_SEED_PASSWORD, String(row.password_hash))).toBe(false);
    }
    expect(snapshot.tables[1]!.rows[0]!.password_hash).toBe('old-1');
  });

  const bundled = path.join(process.cwd(), 'seed-snapshot', 'snapshot.json.gz');
  it.skipIf(!fs.existsSync(bundled))('loads none of the password hashes in the bundled snapshot', () => {
    const real = JSON.parse(gunzipSync(fs.readFileSync(bundled)).toString('utf8')) as DataSnapshot;
    const before = real.tables.find((table) => table.name === 'users')!.rows;
    expect(before.length).toBeGreaterThan(0);
    const old = new Set(before.map((row) => String(row.password_hash)));
    const after = withSnapshotPassword(real, OWN).tables.find((table) => table.name === 'users')!.rows;
    expect(after).toHaveLength(before.length);
    const hashes = new Set(after.map((row) => String(row.password_hash)));
    expect(hashes.size).toBe(1);
    expect(verifyPassword(OWN, [...hashes][0]!)).toBe(true);
    // Whatever demo password the snapshot was built with, none of its hashes is loaded.
    expect([...hashes].filter((hash) => old.has(hash))).toEqual([]);
    // No other table carries a password hash column the restore would load as is.
    const others = real.tables.filter(
      (table) => table.name !== 'users' && table.rows.some((row) => 'password_hash' in row),
    );
    expect(others.map((table) => table.name)).toEqual([]);
  });
});
