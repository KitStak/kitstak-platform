/**
 * What a full migration run leaves on `core.entitlements.module` (AF-14): exactly one check, the
 * owner's `entitlements_module_known`, with the list of `ENTITLEMENT_MODULES`. Runs against
 * DATABASE_URL after `deploy/ci/db-setup.sh` (every runner, in the documented order); skipped when
 * the database does not answer.
 */
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { ENTITLEMENT_MODULES } from './schema/core/billing';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak',
  max: 1,
  connectionTimeoutMillis: 1_500,
});

async function ready(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('core.entitlements') is not null as ok",
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

const available = await ready();

describe.skipIf(!available)('core.entitlements module check (database)', () => {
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
