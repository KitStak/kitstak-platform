/**
 * T-26, ADR-022: the retention policy against real Postgres (DATABASE_URL, migrated with
 * deploy/ci/db-setup.sh or deploy/dev/db-setup.sh). Everything runs inside one transaction that is
 * rolled back. In CI (`CI=true`) or with `REQUIRE_DB=1` a missing database fails the suite.
 *
 * One organization buys CRM and Projects, then removes CRM (the write the Stripe sync makes for an
 * app that left the plan: `canceled`, period end = the moment of removal). The clock is moved with
 * fake Date only. Proves LIFE-05 and LIFE-06:
 *  - removal starts a 90 day recovery period, and the app is view only for all of it;
 *  - expiry: from the retention end the app is reported as eligible, and nothing else happens: it
 *    is still view only, and every entitlement row and data row is as it was (kept data);
 *  - a contract extends the period for that organization only; a legal hold removes the end;
 *  - restoration: adding the app again, before or after the retention end, gives full access with
 *    the same data, and ends the clock;
 *  - a paused or unpaid plan does not start the clock;
 *  - the database refuses to turn purge on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { EntitlementsDb } from './db';
import { revokeModule } from './grant';
import type { Module } from './modules';
import { clearEntitlementsCache, getModuleAccess, resetBillingStampProbe } from './read';
import { clearRetentionRow, getOrgRetention, retentionReport } from './retention';
import { setEntitlement } from './write';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 2000 });
const TABLES = [
  'core.entitlements',
  'core.organization',
  'core.billing_subscriptions',
  'core.retention_policies',
  'crm.activity_log',
];

async function ready(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ missing: string[] }>(
      'select array(select t from unnest($1::text[]) t where to_regclass(t) is null) as missing',
      [TABLES],
    );
    const missing = rows[0]?.missing ?? TABLES;
    if (missing.length === 0) return true;
    return notReady(`tables missing: ${missing.join(', ')} (run deploy/ci/db-setup.sh)`);
  } catch (error) {
    return notReady(
      `no database at DATABASE_URL (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function notReady(reason: string): false {
  const message = `DATABASE TESTS SKIPPED: ${reason}.`;
  if (process.env.CI === 'true' || process.env.REQUIRE_DB === '1') throw new Error(message);
  process.stderr.write(`\n!!! ${message} !!!\n\n`);
  return false;
}

const available = await ready();
vi.setConfig({ testTimeout: 30_000 });

const DAY = 24 * 60 * 60 * 1000;
const BOUGHT = new Date('2026-11-01T09:00:00.000Z');
const REMOVED = new Date('2026-12-01T10:00:00.000Z');
const RETENTION_END = new Date(REMOVED.getTime() + 90 * DAY);

function at(date: Date): void {
  vi.setSystemTime(date);
}

describe.skipIf(!available)('the retention policy (T-26, ADR-022, database)', () => {
  let client: pg.PoolClient;
  let db: EntitlementsDb;
  let org: string;
  let otherOrg: string;
  let baseline: string;

  async function newOrg(name: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `insert into core.organization (name, slug, created_at)
       values ($1, 't26-' || substr(md5(random()::text), 1, 12), now()) returning id`,
      [name],
    );
    return rows[0]!.id;
  }

  /** The Stripe sync's write for an app in the plan (`active`) or one that left it (`canceled`). */
  async function billingWrite(orgId: string, module: Module, status: 'active' | 'canceled', periodEnd: Date) {
    await expect(
      setEntitlement(db, {
        orgId,
        module,
        status,
        source: 'stripe',
        periodEnd,
        seats: 3,
        stripeSubscriptionId: 'sub_t26',
        stripePriceId: `price_${module}`,
      }),
    ).resolves.toBe(true);
  }

  async function subscription(orgId: string, status: string, products: readonly Module[]): Promise<void> {
    const items = JSON.stringify(products.map((product) => ({ product, quantity: 1, unitCents: 1000 })));
    await client.query(
      `insert into core.billing_subscriptions
         (org_id, gateway, gateway_subscription_id, gateway_customer_id, status, interval, items)
       values ($1::uuid, 'test', 'sub_t26_' || $1::text, 'cus_t26', $2, 'monthly', $3::jsonb)
       on conflict (org_id) do update set status = excluded.status, items = excluded.items`,
      [orgId, status, items],
    );
  }

  /** The app's data rows, as JSON, for a before and after comparison. */
  async function dataOf(orgId: string): Promise<string> {
    const { rows } = await client.query<{ snapshot: unknown }>(
      `select coalesce(json_agg(row_to_json(a) order by a.id), '[]') as snapshot
         from crm.activity_log a where a.org_id = $1`,
      [orgId],
    );
    return JSON.stringify(rows[0]!.snapshot);
  }

  async function entitlementRows(orgId: string): Promise<string> {
    const { rows } = await client.query<{ snapshot: unknown }>(
      `select coalesce(json_agg(row_to_json(e) order by e.module), '[]') as snapshot
         from core.entitlements e where e.org_id = $1`,
      [orgId],
    );
    return JSON.stringify(rows[0]!.snapshot);
  }

  async function policy(orgId: string, module: Module | null, days: number, basis: string, hold = false) {
    await client.query(
      `insert into core.retention_policies (org_id, module, recovery_days, basis, legal_hold)
       values ($1, $2, $3, $4, $5)`,
      [orgId, module, days, basis, hold],
    );
  }

  async function reportFor(orgId: string) {
    return (await retentionReport(db)).filter((row) => row.orgId === orgId);
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    vi.useFakeTimers({ toFake: ['Date'] });
    at(BOUGHT);
    resetBillingStampProbe();
    clearEntitlementsCache();
    client = await pool.connect();
    await client.query('BEGIN');
    db = drizzle(client) as unknown as EntitlementsDb;

    org = await newOrg('T-26 removes CRM');
    otherOrg = await newOrg('T-26 bystander');
    await billingWrite(org, 'crm', 'active', new Date(BOUGHT.getTime() + 30 * DAY));
    await billingWrite(org, 'projects', 'active', new Date(BOUGHT.getTime() + 30 * DAY));
    await subscription(org, 'active', ['crm', 'projects']);
    for (const action of ['company.created', 'contact.created', 'deal.created'])
      await client.query('insert into crm.activity_log (org_id, action) values ($1, $2)', [org, action]);
    baseline = await dataOf(org);
  });

  afterEach(async () => {
    clearEntitlementsCache();
    await client.query('delete from core.retention_policies where org_id = any($1::uuid[])', [
      [org, otherOrg],
    ]);
  });

  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('the migration seeds the platform default of 90 days, with purge off', async () => {
    const { rows } = await client.query(
      `select recovery_days, basis, legal_hold, purge_enabled from core.retention_policies
        where org_id is null and module is null`,
    );
    expect(rows).toEqual([{ recovery_days: 90, basis: 'default', legal_hold: false, purge_enabled: false }]);
  });

  it('an app in the plan has no retention clock', async () => {
    const state = await getOrgRetention(db, org);
    expect(state.crm).toBeNull();
    expect(state.projects).toBeNull();
    // An app that was never added has no row and no clock either.
    expect(state.ledger).toBeNull();
    await expect(reportFor(org)).resolves.toEqual([]);
  });

  it('removing an app starts a 90 day recovery period and the app is view only', async () => {
    at(REMOVED);
    await billingWrite(org, 'crm', 'canceled', REMOVED);
    await subscription(org, 'active', ['projects']);
    at(new Date(REMOVED.getTime() + DAY));
    await expect(getModuleAccess(db, org, 'crm')).resolves.toBe('read_only');
    const state = await getOrgRetention(db, org);
    expect(state.crm).toEqual({
      module: 'crm',
      access: 'read_only',
      endedAt: REMOVED,
      endsAt: RETENTION_END,
      recoveryDays: 90,
      basis: 'default',
      legalHold: false,
      eligible: false,
    });
    // The app that stayed in the plan is untouched.
    expect(state.projects).toBeNull();
    await expect(getModuleAccess(db, org, 'projects')).resolves.toBe('full');
    const report = await reportFor(org);
    expect(report.map((row) => [row.module, row.eligible])).toEqual([['crm', false]]);
    expect(report[0]).toMatchObject({ orgName: 'T-26 removes CRM', endsAt: RETENTION_END });
  });

  it('expiry: from the retention end the app is eligible, still view only, and no row changed', async () => {
    const rowsBefore = await entitlementRows(org);
    at(new Date(RETENTION_END.getTime() - 1000));
    await expect(reportFor(org)).resolves.toMatchObject([{ module: 'crm', eligible: false }]);
    for (const now of [RETENTION_END, new Date(RETENTION_END.getTime() + 365 * DAY)]) {
      at(now);
      clearEntitlementsCache();
      await expect(reportFor(org)).resolves.toMatchObject([{ module: 'crm', eligible: true }]);
      expect((await getOrgRetention(db, org)).crm).toMatchObject({ eligible: true, access: 'read_only' });
      // View only, never locked: expiry takes no access away.
      await expect(getModuleAccess(db, org, 'crm')).resolves.toBe('read_only');
      // Kept data: reading the report and passing the end wrote and deleted nothing.
      await expect(dataOf(org)).resolves.toBe(baseline);
      await expect(entitlementRows(org)).resolves.toBe(rowsBefore);
    }
  });

  it('a contract extends the period for that organization only', async () => {
    await billingWrite(otherOrg, 'crm', 'canceled', REMOVED);
    await policy(org, null, 365, 'contract');
    at(new Date(RETENTION_END.getTime() + DAY));
    expect((await getOrgRetention(db, org)).crm).toMatchObject({
      endsAt: new Date(REMOVED.getTime() + 365 * DAY),
      recoveryDays: 365,
      basis: 'contract',
      eligible: false,
    });
    expect((await getOrgRetention(db, otherOrg)).crm).toMatchObject({
      endsAt: RETENTION_END,
      basis: 'default',
      eligible: true,
    });
  });

  it('a row that would shorten the period has no effect', async () => {
    await policy(org, 'crm', 10, 'contract');
    at(new Date(REMOVED.getTime() + 20 * DAY));
    expect((await getOrgRetention(db, org)).crm).toMatchObject({ endsAt: RETENTION_END, eligible: false });
  });

  it('a legal hold removes the end: never eligible, and listed last in the report', async () => {
    await policy(org, 'crm', 90, 'legal_hold', true);
    at(new Date(RETENTION_END.getTime() + 3650 * DAY));
    expect((await getOrgRetention(db, org)).crm).toMatchObject({
      endsAt: null,
      legalHold: true,
      eligible: false,
    });
    const report = await retentionReport(db);
    expect(report.at(-1)).toMatchObject({ orgId: org, module: 'crm', endsAt: null });
  });

  it('clearing a row never drops a legal hold: the hold is lifted first', async () => {
    await policy(org, 'crm', 90, 'legal_hold', true);
    await policy(org, null, 365, 'contract');
    const writer = db as unknown as Parameters<typeof clearRetentionRow>[0];
    expect(await clearRetentionRow(writer, org, 'crm')).toBe('held');
    expect((await getOrgRetention(db, org)).crm).toMatchObject({ endsAt: null, legalHold: true });
    expect(await clearRetentionRow(writer, org, null)).toBe('cleared');
    expect(await clearRetentionRow(writer, org, null)).toBe('none');
    await client.query(
      `update core.retention_policies set legal_hold = false, basis = 'contract' where org_id = $1 and module = 'crm'`,
      [org],
    );
    expect(await clearRetentionRow(writer, org, 'crm')).toBe('cleared');
    expect((await getOrgRetention(db, org)).crm).toMatchObject({ endsAt: RETENTION_END, legalHold: false });
  });

  it('a staff revoke locks the app and its data has the same clock', async () => {
    const revokedAt = new Date(REMOVED.getTime() + 5 * DAY);
    at(revokedAt);
    await revokeModule(db, otherOrg, 'wms');
    at(new Date(revokedAt.getTime() + DAY));
    expect((await getOrgRetention(db, otherOrg)).wms).toMatchObject({
      access: 'locked',
      endedAt: revokedAt,
      endsAt: new Date(revokedAt.getTime() + 90 * DAY),
    });
  });

  it('a paused or unpaid plan does not start the clock: the plan still carries the app', async () => {
    // What the sync writes for a pause: `canceled` with the pause start, the subscription still open.
    at(new Date(REMOVED.getTime() + 10 * DAY));
    await billingWrite(org, 'projects', 'canceled', new Date(REMOVED.getTime() + 9 * DAY));
    await expect(getModuleAccess(db, org, 'projects')).resolves.toBe('read_only');
    for (const status of ['active', 'unpaid']) {
      await subscription(org, status, ['projects']);
      expect((await getOrgRetention(db, org)).projects).toBeNull();
      expect((await reportFor(org)).map((row) => row.module)).toEqual(['crm']);
    }
    // The plan ends: now the clock runs, from the day the sync wrote.
    await subscription(org, 'canceled', ['projects']);
    expect((await getOrgRetention(db, org)).projects).toMatchObject({
      endedAt: new Date(REMOVED.getTime() + 9 * DAY),
      eligible: false,
    });
  });

  it('restoration: adding the app again after the retention end gives full access with the same data', async () => {
    at(new Date(RETENTION_END.getTime() + 30 * DAY));
    expect((await getOrgRetention(db, org)).crm).toMatchObject({ eligible: true });
    await billingWrite(org, 'crm', 'active', new Date(RETENTION_END.getTime() + 60 * DAY));
    await subscription(org, 'active', ['crm']);
    await expect(getModuleAccess(db, org, 'crm')).resolves.toBe('full');
    expect((await getOrgRetention(db, org)).crm).toBeNull();
    expect((await reportFor(org)).map((row) => row.module)).not.toContain('crm');
    await expect(dataOf(org)).resolves.toBe(baseline);
  });

  it('the database refuses to turn purge on, and refuses a hold that is not named one', async () => {
    await client.query('SAVEPOINT purge');
    await expect(
      client.query(`update core.retention_policies set purge_enabled = true where org_id is null`),
    ).rejects.toThrow(/retention_policies_purge_off/);
    await client.query('ROLLBACK TO SAVEPOINT purge');
    await expect(
      client.query(
        `insert into core.retention_policies (org_id, recovery_days, basis, legal_hold) values ($1, 90, 'contract', true)`,
        [org],
      ),
    ).rejects.toThrow(/retention_policies_hold_basis/);
    await client.query('ROLLBACK TO SAVEPOINT purge');
    // One row per organization and app.
    await policy(org, 'crm', 120, 'contract');
    await expect(policy(org, 'crm', 200, 'contract')).rejects.toThrow(/retention_policies_scope_unique/);
    await client.query('ROLLBACK TO SAVEPOINT purge');
  });
});
