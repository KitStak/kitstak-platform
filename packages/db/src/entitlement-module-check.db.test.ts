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
    const { rows } = await pool.query<{ name: string; def: string; validated: boolean }>(
      `select c.conname as name, pg_get_constraintdef(c.oid) as def, c.convalidated as validated
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
        where c.conrelid = 'core.entitlements'::regclass and c.contype = 'c' and a.attname = 'module'`,
    );
    expect(rows.map((row) => row.name)).toEqual(['entitlements_module_known']);
    expect(rows[0]!.validated).toBe(true);
    // Include all text literals. A letters-only match silently ignored extra codes such as extra1.
    const listed = [...rows[0]!.def.matchAll(/'((?:''|[^'])*)'::text/g)].map((match) => match[1]);
    expect(listed).toEqual([...ENTITLEMENT_MODULES]);
  });

  it('accepts every registered module and rejects an unknown one on a temporary copy', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'CREATE TEMP TABLE module_probe (LIKE core.entitlements INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP',
      );
      const add = (modules: readonly string[]) =>
        client.query(
          `insert into pg_temp.module_probe (org_id, module, status)
           select gen_random_uuid(), code, 'active' from unnest($1::text[]) as codes(code)`,
          [modules],
        );
      expect((await add(ENTITLEMENT_MODULES)).rowCount).toBe(ENTITLEMENT_MODULES.length);
      await expect(add(['extra1'])).rejects.toMatchObject({
        code: '23514',
        constraint: 'entitlements_module_known',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
