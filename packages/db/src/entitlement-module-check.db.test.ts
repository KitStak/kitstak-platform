/**
 * What a full migration run leaves on `core.entitlements.module` (AF-14): exactly one check, the
 * owner's `entitlements_module_known`, with the list of `ENTITLEMENT_MODULES`. Runs against
 * DATABASE_URL after `deploy/ci/db-setup.sh` (every runner, in the documented order). Skips with a
 * warning locally when the database does not answer, and fails in CI (`CI=true`).
 */
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { databaseReady, TEST_DATABASE_URL } from './programs/test-support';
import { ENTITLEMENT_MODULES } from './schema/core/billing';

const ready = await databaseReady(['core.entitlements']);

describe.skipIf(!ready)('core.entitlements module check (database)', () => {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });

  afterAll(async () => {
    await pool.end();
  });

  it('is one check, the owner, with every module', async () => {
    const { rows } = await pool.query<{ name: string; def: string }>(
      `select conname as name, pg_get_constraintdef(oid) as def
         from pg_constraint
        where conrelid = 'core.entitlements'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%module%'`,
    );
    expect(rows.map((row) => row.name)).toEqual(['entitlements_module_known']);
    const listed = [...rows[0]!.def.matchAll(/'([a-z_]+)'::text/g)].map((match) => match[1]);
    expect(listed).toEqual([...ENTITLEMENT_MODULES]);
  });
});
