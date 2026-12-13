/**
 * Against the local dev Postgres (DATABASE_URL, default the database from docs/billing/DEV.md).
 * Everything runs inside one transaction that is rolled back, so no row is left behind. Skipped
 * when the database or the tables are not available.
 *
 * Proves with real SQL what the mock test can only describe: every column is written, a live manual
 * grant and a staff revoke survive a trial write and a gateway write, a grant or a release lifts a
 * revoke, and a released row can be replaced.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { EntitlementsDb } from './db';
import { grantModule, releaseModule, revokeModule } from './grant';
import { moduleFlags, getModuleAccess, getEntitlementsFresh, moduleAccess } from './read';
import { setEntitlement } from './write';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 1500 });

async function ready(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('core.entitlements') is not null and to_regclass('core.organization') is not null as ok",
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

const available = await ready();
vi.setConfig({ testTimeout: 30_000 });

describe.skipIf(!available)('setEntitlement (database)', () => {
  let client: pg.PoolClient;
  let db: EntitlementsDb;
  let orgId: string;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const org = await client.query<{ id: string }>(
      `insert into core.organization (name, slug, created_at)
       values ('Entitlement Writer Test', 'entitlement-writer-test-' || substr(md5(random()::text), 1, 12), now())
       returning id`,
    );
    orgId = org.rows[0]!.id;
    db = drizzle(client) as unknown as EntitlementsDb;
  });

  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  });

  const periodEnd = new Date('2026-12-07T12:00:00.000Z');

  it('writes every column and updates them on the next write', async () => {
    await expect(
      setEntitlement(db, {
        orgId,
        module: 'crm',
        status: 'trialing',
        source: 'trial',
        periodEnd,
        seats: 5,
        stripeSubscriptionId: null,
        stripePriceId: null,
      }),
    ).resolves.toBe(true);

    await expect(
      setEntitlement(db, {
        orgId,
        module: 'crm',
        status: 'active',
        source: 'stripe',
        periodEnd,
        seats: 6,
        stripeSubscriptionId: 'sub_test_1',
        stripePriceId: 'price_test_kitstak_crm_monthly',
      }),
    ).resolves.toBe(true);

    const { rows } = await client.query(
      `select status, source, seats, stripe_subscription_id, stripe_price_id, current_period_end
         from core.entitlements where org_id = $1 and module = 'crm'`,
      [orgId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'active',
      source: 'stripe',
      seats: 6,
      stripe_subscription_id: 'sub_test_1',
      stripe_price_id: 'price_test_kitstak_crm_monthly',
    });
    expect(new Date(rows[0].current_period_end as string).toISOString()).toBe(periodEnd.toISOString());
  });

  it('never overwrites a live manual grant', async () => {
    await grantModule(db, orgId, 'wms', 'manual');

    for (const source of ['trial', 'stripe'] as const) {
      await expect(
        setEntitlement(db, {
          orgId,
          module: 'wms',
          status: 'canceled',
          source,
          periodEnd: new Date('2020-01-01T00:00:00.000Z'),
          seats: null,
          stripeSubscriptionId: null,
          stripePriceId: null,
        }),
      ).resolves.toBe(false);
    }

    const snapshot = await getEntitlementsFresh(db, orgId);
    expect(snapshot.wms).toMatchObject({ status: 'active', source: 'manual' });
    expect(moduleAccess(snapshot.wms)).toBe('full');
  });

  /** A gateway write for a subscription that still bills the app. */
  const billed = (
    module: 'projects' | 'pulse' | 'crew' | 'ledger',
    status: 'active' | 'canceled' = 'active',
  ) =>
    setEntitlement(db, {
      orgId,
      module,
      status,
      source: 'stripe',
      periodEnd:
        status === 'active' ? new Date(Date.now() + 30 * 86_400_000) : new Date(Date.now() - 86_400_000),
      seats: 3,
      stripeSubscriptionId: 'sub_test_revoke',
      stripePriceId: 'price_test_revoke',
    });
  const access = async (module: 'projects' | 'pulse' | 'crew' | 'ledger') =>
    moduleAccess((await getEntitlementsFresh(db, orgId))[module]);

  it('reads capability changes immediately without mutating the cached plan', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      await grantModule(db, orgId, 'wms', 'manual');
      const read = () => getModuleAccess(db, orgId, 'wms', 'crm.wms.activity');
      expect(await read()).toBe('full');
      await client.query("insert into core.capability_settings values ($1,'crm.wms.activity',false)", [
        orgId,
      ]);
      expect(await read()).toBe('locked');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      expect((await moduleFlags(db, orgId)).wms).toBe(true);
      await client.query("insert into core.capability_settings values ($1,'wms.app',false)", [orgId]);
      expect(await moduleFlags(db, orgId)).toMatchObject({ wms: false, crm: true });
      await client.query("delete from core.capability_settings where org_id=$1 and capability='wms.app'", [
        orgId,
      ]);
      expect((await moduleFlags(db, orgId)).wms).toBe(true);
      expect(await read()).toBe('locked');
      expect(await getModuleAccess(db, orgId, 'wms', 'crm.wms.client_link')).toBe('full');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      expect(await getModuleAccess(db, orgId, 'wms', 'crm.wms.client_link')).toBe('full');
      expect(await getModuleAccess(db, orgId, 'wms')).toBe('full');
      expect(await moduleFlags(db, orgId)).toMatchObject({ wms: true, ledger: false });
      await grantModule(db, orgId, 'crm', 'manual');
      await client.query("insert into core.capability_settings values ($1,'wms.app',false)", [orgId]);
      expect(await moduleFlags(db, orgId)).toMatchObject({ wms: false, crm: true });
      await client.query('update core.capability_settings set enabled=true where org_id=$1', [orgId]);
      expect(await read()).toBe('full');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a staff revoke sticks: neither a Stripe sync that still bills the app nor a trial opens it', async () => {
    await expect(billed('pulse')).resolves.toBe(true);
    await revokeModule(db, orgId, 'pulse', 'manual');
    expect(await access('pulse')).toBe('locked');

    await expect(billed('pulse')).resolves.toBe(false);
    await expect(billed('pulse', 'canceled')).resolves.toBe(false);
    await expect(
      setEntitlement(db, {
        orgId,
        module: 'pulse',
        status: 'trialing',
        source: 'trial',
        periodEnd: new Date(Date.now() + 86_400_000),
        seats: 3,
        stripeSubscriptionId: null,
        stripePriceId: null,
      }),
    ).resolves.toBe(false);
    expect((await getEntitlementsFresh(db, orgId)).pulse).toMatchObject({
      status: 'canceled',
      source: 'manual',
    });
    expect(await access('pulse')).toBe('locked');
  });

  it('a grant lifts a revoke, and a manual write replaces anything', async () => {
    await revokeModule(db, orgId, 'crew', 'manual');
    await grantModule(db, orgId, 'crew', 'manual');
    expect(await access('crew')).toBe('full');

    await revokeModule(db, orgId, 'crew', 'manual');
    await expect(
      setEntitlement(db, {
        orgId,
        module: 'crew',
        status: 'active',
        source: 'manual',
        periodEnd: null,
        seats: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
      }),
    ).resolves.toBe(true);
    expect((await getEntitlementsFresh(db, orgId)).crew).toMatchObject({
      status: 'active',
      source: 'manual',
    });
    // The manual write cleared the revoke: a later revoke and release behave as new.
    const { rows } = await client.query(
      `select revoked_at from core.entitlements where org_id = $1 and module = 'crew'`,
      [orgId],
    );
    expect(rows[0].revoked_at).toBeNull();
  });

  it('a release hands a revoked app or an ended manual grant back to billing', async () => {
    // A revoke, released: locked until the next billing write, which then decides.
    await revokeModule(db, orgId, 'projects', 'manual');
    await expect(releaseModule(db, orgId, 'projects')).resolves.toBe(true);
    expect(await access('projects')).toBe('locked');
    await expect(billed('projects')).resolves.toBe(true);
    expect(await access('projects')).toBe('full');

    // A manual grant ended by staff: the same, and a trial may follow.
    await grantModule(db, orgId, 'ledger', 'manual');
    await expect(releaseModule(db, orgId, 'ledger')).resolves.toBe(true);
    expect(await access('ledger')).toBe('locked');
    await expect(
      setEntitlement(db, {
        orgId,
        module: 'ledger',
        status: 'trialing',
        source: 'trial',
        periodEnd: new Date(Date.now() + 86_400_000),
        seats: 3,
        stripeSubscriptionId: null,
        stripePriceId: null,
      }),
    ).resolves.toBe(true);
    expect(await access('ledger')).toBe('full');

    // A row billing owns is not touched by a release.
    await expect(releaseModule(db, orgId, 'projects')).resolves.toBe(false);
    expect((await getEntitlementsFresh(db, orgId)).projects).toMatchObject({
      status: 'active',
      source: 'stripe',
    });
  });
});
