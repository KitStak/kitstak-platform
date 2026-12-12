/**
 * OA-20: what a trial's natural end does, against real Postgres (DATABASE_URL, migrated with
 * deploy/ci/db-setup.sh or deploy/dev/db-setup.sh). Everything runs inside one transaction that is
 * rolled back, so no row is left behind. In CI (`CI=true`) or with `REQUIRE_DB=1` a missing
 * database fails the suite instead of skipping it.
 *
 * The two production trials (`test-walker-co` CRM, ends 2026-12-17; `veda-test` Projects, ends
 * 2026-12-18) are mirrored by two throwaway organizations with trial rows written the way
 * `startTrial` writes them (`setEntitlement`, status `trialing`, source `trial`). The clock is
 * moved with fake Date only. Proves, per SUBSCRIPTION_LIFECYCLE.md TR-4, TR-5, TR-15 and
 * SL-11 and ADR-015 and ADR-022:
 *  - past its end a trial reads view only (not locked, not full) in the gate (`getModuleAccess`,
 *    `hasModule`, which every app's gate asks) and in the background job check (`jobs.ts`);
 *  - expiry writes nothing: the entitlement row and the app's data rows are as they were;
 *  - a later manual grant (`grantModule`, what the grant CLI runs) restores full access with the
 *    same data;
 *  - a later purchase (the Stripe sync's `setEntitlement` write, TR-5) restores full access with the
 *    same data, and after a manual grant a purchase leaves the grant in place (SL-11).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { EntitlementsDb } from './db';
import { grantModule } from './grant';
import { jobAccess, jobMayRun, type JobLog } from './jobs';
import type { Module } from './modules';
import { clearEntitlementsCache, getModuleAccess, hasModule, resetBillingStampProbe } from './read';
import { setEntitlement } from './write';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 2000 });
const TABLES = ['core.entitlements', 'core.organization', 'crm.activity_log', 'pm.labels'];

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

/** The trial ends as in production; the time of day is what startTrial would have written. */
const CRM_TRIAL_END = new Date('2026-12-17T15:04:05.000Z');
const PROJECTS_TRIAL_END = new Date('2026-12-18T09:30:00.000Z');
const HOUR = 60 * 60 * 1000;

function at(date: Date): void {
  vi.setSystemTime(date);
}

/** A job log that keeps its lines, so the skip line can be checked. */
function memoryLog(): JobLog & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (message) => void lines.push(`info ${message}`),
    error: (message) => void lines.push(`error ${message}`),
  };
}

describe.skipIf(!available)('a trial that ends while billing is off (OA-20, database)', () => {
  let client: pg.PoolClient;
  let db: EntitlementsDb;
  let crmOrg: string;
  let projectsOrg: string;
  let crmBaseline: string;
  let projectsBaseline: string;

  async function newOrg(name: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `insert into core.organization (name, slug, created_at)
       values ($1, 'oa20-' || substr(md5(random()::text), 1, 12), now()) returning id`,
      [name],
    );
    return rows[0]!.id;
  }

  async function startTrial(orgId: string, module: Module, periodEnd: Date): Promise<void> {
    // The write startTrial makes (packages/billing/src/server/trial.ts) for each app in the trial.
    await expect(
      setEntitlement(db, {
        orgId,
        module,
        status: 'trialing',
        source: 'trial',
        periodEnd,
        seats: 3,
        stripeSubscriptionId: null,
        stripePriceId: null,
      }),
    ).resolves.toBe(true);
  }

  /** Every entitlement row and app data row of the org, as JSON, for a before and after comparison. */
  async function rowsOf(orgId: string): Promise<string> {
    const { rows } = await client.query<{ snapshot: unknown }>(
      `select json_build_object(
         'entitlements', (select coalesce(json_agg(row_to_json(e) order by e.module), '[]') from core.entitlements e where e.org_id = $1),
         'crm_activity', (select coalesce(json_agg(row_to_json(a) order by a.id), '[]') from crm.activity_log a where a.org_id = $1),
         'pm_labels', (select coalesce(json_agg(row_to_json(l) order by l.id), '[]') from pm.labels l where l.org_id = $1)
       ) as snapshot`,
      [orgId],
    );
    return JSON.stringify(rows[0]!.snapshot);
  }

  async function count(table: 'crm.activity_log' | 'pm.labels', orgId: string): Promise<number> {
    const { rows } = await client.query<{ n: string }>(
      `select count(*) as n from ${table} where org_id = $1`,
      [orgId],
    );
    return Number(rows[0]!.n);
  }

  async function access(orgId: string, module: Module) {
    return getModuleAccess(db, orgId, module);
  }

  async function job(orgId: string, module: Module, log = memoryLog()) {
    const ran = await jobMayRun({
      module,
      orgId,
      job: 'scheduler tick',
      readAccess: () => getModuleAccess(db, orgId, module),
      log,
      env: {},
    });
    return { ran, lines: log.lines };
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    vi.useFakeTimers({ toFake: ['Date'] });
    at(new Date('2026-12-11T12:00:00.000Z'));
    resetBillingStampProbe();
    clearEntitlementsCache();
    client = await pool.connect();
    await client.query('BEGIN');
    db = drizzle(client) as unknown as EntitlementsDb;

    crmOrg = await newOrg('OA-20 CRM trial (test-walker-co)');
    projectsOrg = await newOrg('OA-20 Projects trial (veda-test)');
    await startTrial(crmOrg, 'crm', CRM_TRIAL_END);
    await startTrial(projectsOrg, 'projects', PROJECTS_TRIAL_END);
    // The data each organization made during its trial.
    for (const action of ['company.created', 'contact.created', 'deal.created'])
      await client.query('insert into crm.activity_log (org_id, action) values ($1, $2)', [crmOrg, action]);
    for (const name of ['Install', 'Punch list'])
      await client.query('insert into pm.labels (org_id, name) values ($1, $2)', [projectsOrg, name]);
    crmBaseline = await rowsOf(crmOrg);
    projectsBaseline = await rowsOf(projectsOrg);
  });

  afterEach(() => {
    clearEntitlementsCache();
  });

  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('before its end the trial is full in the gate and in background jobs', async () => {
    at(new Date(CRM_TRIAL_END.getTime() - HOUR));
    await expect(access(crmOrg, 'crm')).resolves.toBe('full');
    await expect(hasModule(db, crmOrg, 'crm')).resolves.toBe(true);
    await expect(job(crmOrg, 'crm')).resolves.toEqual({ ran: true, lines: [] });
    // Apps outside the trial were never held: locked.
    await expect(access(crmOrg, 'ledger')).resolves.toBe('locked');
  });

  it('from its end the trial reads view only: not locked, not full', async () => {
    // Exactly at the end instant, then later. A copy cached a moment before the end does not keep it full.
    at(new Date(CRM_TRIAL_END.getTime() - 30_000));
    await expect(access(crmOrg, 'crm')).resolves.toBe('full');
    for (const now of [
      CRM_TRIAL_END,
      new Date(CRM_TRIAL_END.getTime() + 1000),
      new Date('2027-03-01T00:00:00Z'),
    ]) {
      at(now);
      await expect(access(crmOrg, 'crm')).resolves.toBe('read_only');
      await expect(hasModule(db, crmOrg, 'crm')).resolves.toBe(false);
    }
    at(new Date(PROJECTS_TRIAL_END.getTime() - 1000));
    await expect(access(projectsOrg, 'projects')).resolves.toBe('full');
    at(new Date(PROJECTS_TRIAL_END.getTime() + 1000));
    await expect(access(projectsOrg, 'projects')).resolves.toBe('read_only');
  });

  it('from its end background jobs skip the org as view only and log it', async () => {
    at(new Date(CRM_TRIAL_END.getTime() + HOUR));
    await expect(jobAccess(() => access(crmOrg, 'crm'), {})).resolves.toEqual({
      run: false,
      access: 'read_only',
    });
    await expect(job(crmOrg, 'crm')).resolves.toEqual({
      ran: false,
      lines: ['info [crm] scheduler tick skipped: crm is read_only for this org'],
    });
    at(new Date(PROJECTS_TRIAL_END.getTime() + HOUR));
    await expect(job(projectsOrg, 'projects')).resolves.toEqual({
      ran: false,
      lines: ['info [projects] scheduler tick skipped: projects is read_only for this org'],
    });
  });

  it('expiry writes nothing: the entitlement row and the app data are unchanged', async () => {
    at(new Date('2027-01-31T00:00:00Z'));
    await access(crmOrg, 'crm');
    await job(crmOrg, 'crm');
    await access(projectsOrg, 'projects');
    await job(projectsOrg, 'projects');
    expect(await rowsOf(crmOrg)).toBe(crmBaseline);
    expect(await rowsOf(projectsOrg)).toBe(projectsBaseline);
    expect(await count('crm.activity_log', crmOrg)).toBe(3);
    expect(await count('pm.labels', projectsOrg)).toBe(2);
    const { rows } = await client.query<{ status: string; source: string; end: Date }>(
      `select status, source, current_period_end as "end" from core.entitlements where org_id = $1`,
      [crmOrg],
    );
    expect(rows).toEqual([{ status: 'trialing', source: 'trial', end: CRM_TRIAL_END }]);
  });

  it('a later manual grant (the grant CLI) restores full access with all the data', async () => {
    at(new Date('2027-01-31T00:00:00Z'));
    await expect(access(crmOrg, 'crm')).resolves.toBe('read_only');
    await grantModule(db, crmOrg, 'crm', 'manual');
    await expect(access(crmOrg, 'crm')).resolves.toBe('full');
    await expect(hasModule(db, crmOrg, 'crm')).resolves.toBe(true);
    await expect(job(crmOrg, 'crm')).resolves.toEqual({ ran: true, lines: [] });
    const before = JSON.parse(crmBaseline) as { crm_activity: unknown };
    const after = JSON.parse(await rowsOf(crmOrg)) as {
      crm_activity: unknown;
      entitlements: { source: string }[];
    };
    expect(after.crm_activity).toEqual(before.crm_activity);
    expect(after.entitlements.map((row) => row.source)).toEqual(['manual']);
  });

  it('after a manual grant a purchase leaves the grant in place (SL-11)', async () => {
    at(new Date('2027-01-31T00:00:00Z'));
    await expect(
      setEntitlement(db, {
        orgId: crmOrg,
        module: 'crm',
        status: 'active',
        source: 'stripe',
        periodEnd: new Date('2027-02-28T00:00:00Z'),
        seats: 3,
        stripeSubscriptionId: 'sub_oa20_crm',
        stripePriceId: 'price_oa20_crm',
      }),
    ).resolves.toBe(false);
    await expect(access(crmOrg, 'crm')).resolves.toBe('full');
  });

  it('a later purchase (the Stripe sync write) restores full access with all the data', async () => {
    at(new Date('2027-01-31T00:00:00Z'));
    await expect(access(projectsOrg, 'projects')).resolves.toBe('read_only');
    await expect(
      setEntitlement(db, {
        orgId: projectsOrg,
        module: 'projects',
        status: 'active',
        source: 'stripe',
        periodEnd: new Date('2027-02-28T00:00:00Z'),
        seats: 3,
        stripeSubscriptionId: 'sub_oa20_projects',
        stripePriceId: 'price_oa20_projects',
      }),
    ).resolves.toBe(true);
    await expect(access(projectsOrg, 'projects')).resolves.toBe('full');
    await expect(job(projectsOrg, 'projects')).resolves.toEqual({ ran: true, lines: [] });
    const before = JSON.parse(projectsBaseline) as { pm_labels: unknown };
    const after = JSON.parse(await rowsOf(projectsOrg)) as { pm_labels: unknown };
    expect(after.pm_labels).toEqual(before.pm_labels);
  });
});
