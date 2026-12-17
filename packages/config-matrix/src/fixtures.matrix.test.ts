/**
 * The data setup against a migrated database (DATABASE_URL): every app state is written the way the
 * product writes it and reads back as the level the oracle expects, through the same reader the apps
 * use, with allow-all off. Skipped locally without a database; an error in CI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { MODULES, clearEntitlementsCache, getModuleAccess, type EntitlementsDb } from '@kitstak/entitlements';
import { writePlan, scenario } from './dev-plan';
import { RELEASE_SET, accessFor, uniformVector } from './configurations';
import {
  applyStates,
  createMatrixOrg,
  deleteMatrixOrg,
  matrixDatabaseReady,
  matrixPool,
  provisionWarehouse,
  setupMatrixOwner,
  type MatrixOrg,
} from './fixtures';
import { matrixOrgProblem, readMatrixOrgFacts } from './preview-safety';

const pool = matrixPool();
const ready = await matrixDatabaseReady(pool);
if (!ready) await pool.end();

describe.skipIf(!ready)('matrix data setup (database)', () => {
  let org: MatrixOrg;
  const db = (): EntitlementsDb => drizzle(pool) as unknown as EntitlementsDb;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createMatrixOrg(pool, 'fixtures');
    org = await provisionWarehouse(pool, org);
    await setupMatrixOwner(pool, org);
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

  it('only provisions enabled Core readers and removes every assignment on teardown', async () => {
    const owner = await createMatrixOrg(pool, 'fixtures');
    const grants = async () =>
      (
        await pool.query(
          'select app,template,scopes from core.member_roles where org_id=$1 and user_id=$2 order by app',
          [owner.orgId, owner.userId],
        )
      ).rows;
    const original = process.env.KITSTAK_CORE_ROLE_APPS;
    try {
      const before = await grants();
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
      await setupMatrixOwner(pool, owner);
      expect(await grants()).toEqual(before);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
      await setupMatrixOwner(pool, owner);
      expect((await grants()).filter((r) => r.app === 'crew')).toEqual([
        { app: 'crew', template: 'crew.owner', scopes: { site: 'all' } },
      ]);
      expect((await grants()).filter((r) => r.app !== 'crew')).toEqual(
        before.filter((r) => r.app !== 'crew'),
      );
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crew,crm,ledger,projects,pulse,wms');
      await setupMatrixOwner(pool, owner);
      expect(await grants()).toEqual([
        { app: 'core', template: 'core.owner', scopes: {} },
        { app: 'crew', template: 'crew.owner', scopes: { site: 'all' } },
        { app: 'crm', template: 'crm.owner', scopes: {} },
        { app: 'ledger', template: 'ledger.owner', scopes: {} },
        { app: 'projects', template: 'projects.owner', scopes: { project: 'all' } },
        { app: 'pulse', template: 'pulse.owner', scopes: {} },
        { app: 'wms', template: 'wms.admin', scopes: { warehouse: 'all', client: 'all' } },
      ]);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', original);
      await deleteMatrixOrg(pool, owner);
    }
    expect(await grants()).toEqual([]);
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

  it('the preview runner accepts the fixture org and refuses a customer named Matrix Foods', async () => {
    const facts = await readMatrixOrgFacts(pool, org.orgId);
    expect(facts).toMatchObject({ slug: org.slug, ownerEmails: [org.userEmail] });
    expect(matrixOrgProblem(facts!)).toBeNull();

    // What a sign up of "Matrix Foods" makes: slug matrix-foods, a real owner, no marker.
    const customer = await pool.query<{ id: string }>(
      `insert into core.organization (name, slug, created_at) values ('Matrix Foods', 'matrix-foods', now()) returning id`,
    );
    const customerId = customer.rows[0]!.id;
    const owner = await pool.query<{ id: string }>(
      `insert into core."user" (name, email, email_verified, created_at, updated_at)
       values ('Matrix Foods Owner', 'owner@matrix-foods.example.test', true, now(), now()) returning id`,
    );
    const ownerId = owner.rows[0]!.id;
    try {
      await pool.query(
        `insert into core.member (organization_id, user_id, role, created_at) values ($1, $2, 'owner', now())`,
        [customerId, ownerId],
      );
      const customerFacts = await readMatrixOrgFacts(pool, customerId);
      expect(customerFacts).toMatchObject({ slug: 'matrix-foods', metadata: null });
      expect(matrixOrgProblem(customerFacts!)).toMatch(/not a matrix test org/);
      // Even with the fixture's slug shape and owner address, no marker means no.
      await pool.query(`update core.organization set slug = 'matrix-foods-0123456789' where id = $1`, [
        customerId,
      ]);
      await pool.query(
        `update core."user" set email = 'matrix-foods-0123456789@example.test' where id = $1`,
        [ownerId],
      );
      expect(matrixOrgProblem((await readMatrixOrgFacts(pool, customerId))!)).toMatch(/marker/);
    } finally {
      await pool.query('delete from core.organization where id = $1', [customerId]);
      await pool.query('delete from core."user" where id = $1', [ownerId]);
    }
  });

  it('reads trial, payment and cancellation fixtures through the production entitlement resolver', async () => {
    await applyStates(pool, org.orgId, uniformVector('A'));
    await writePlan(db(), org.orgId, scenario(['portal', 'TEDPUC']).states);
    const levels = await Promise.all(MODULES.map((module) => getModuleAccess(db(), org.orgId, module)));
    expect(levels).toEqual(['full', 'read_only', 'full', 'read_only', 'read_only', 'full']);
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
