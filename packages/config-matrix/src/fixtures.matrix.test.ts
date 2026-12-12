/**
 * The data setup against a migrated database (DATABASE_URL): every app state is written the way the
 * product writes it and reads back as the level the oracle expects, through the same reader the apps
 * use, with allow-all off. Skipped locally without a database; an error in CI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { MODULES, clearEntitlementsCache, getModuleAccess, type EntitlementsDb } from '@kitstak/entitlements';
import { RELEASE_SET, accessFor } from './configurations';
import {
  applyStates,
  createMatrixOrg,
  deleteMatrixOrg,
  matrixDatabaseReady,
  matrixPool,
  provisionWarehouse,
  type MatrixOrg,
} from './fixtures';

const pool = matrixPool();
const ready = await matrixDatabaseReady(pool);
if (!ready) await pool.end();

describe.skipIf(!ready)('matrix data setup (database)', () => {
  let org: MatrixOrg;
  const db = (): EntitlementsDb => drizzle(pool) as unknown as EntitlementsDb;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await provisionWarehouse(pool, await createMatrixOrg(pool, 'fixtures'));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    clearEntitlementsCache();
    await deleteMatrixOrg(pool, org);
    const left = await pool.query('select 1 from core.organization where id = $1', [org.orgId]);
    const schema = await pool.query('select 1 from pg_namespace where nspname = $1', [org.warehouseSchema]);
    await pool.end();
    expect(left.rowCount).toBe(0);
    expect(schema.rowCount).toBe(0);
  });

  it('gives the organization an active warehouse with the platform tables', async () => {
    const tenant = await pool.query<{ schema_name: string; status: string }>(
      'select schema_name, status from core.wms_tenants where org_id = $1',
      [org.orgId],
    );
    expect(tenant.rows[0]).toEqual({ schema_name: org.warehouseSchema, status: 'active' });
    const tables = await pool.query<{ n: number }>(
      `select (select count(*)::int from information_schema.tables where table_schema = $1)
            - (select count(*)::int from information_schema.tables where table_schema = 'wms' and table_type = 'BASE TABLE') as n`,
      [org.warehouseSchema],
    );
    expect(tables.rows[0]?.n).toBe(0);
  });

  it('every configuration reads back as its levels, in any order', async () => {
    for (const configuration of [...RELEASE_SET, ...[...RELEASE_SET].reverse()]) {
      await applyStates(pool, org.orgId, configuration.states);
      for (const module of MODULES) {
        expect(
          await getModuleAccess(db(), org.orgId, module),
          `${configuration.id} ${module} ${configuration.states[module]}`,
        ).toBe(accessFor(configuration.states[module]));
      }
    }
  });

  it('writes no row for an absent app and keeps a row for a locked one (CM-7)', async () => {
    await applyStates(pool, org.orgId, {
      crm: 'A',
      wms: 'L',
      projects: 'V',
      pulse: 'F',
      crew: 'A',
      ledger: 'L',
    });
    const rows = await pool.query<{ module: string; status: string; source: string; revoked: boolean }>(
      `select module, status, source, revoked_at is not null as revoked
         from core.entitlements where org_id = $1 order by module`,
      [org.orgId],
    );
    expect(rows.rows).toEqual([
      { module: 'ledger', status: 'canceled', source: 'manual', revoked: true },
      { module: 'projects', status: 'canceled', source: 'stripe', revoked: false },
      { module: 'pulse', status: 'active', source: 'manual', revoked: false },
      { module: 'wms', status: 'canceled', source: 'manual', revoked: true },
    ]);
  });
});
