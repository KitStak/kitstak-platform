/**
 * Linking a Pulse job that already exists to a won deal (fix F-11), against the dev Postgres.
 *
 * Before: a won deal whose client already had a job in Pulse (J-1003) offered only "New Pulse job
 * from this deal", and there was no way to link the job, so people made a duplicate. Now the
 * Profit tab lists the client's open jobs to link; linking writes a `related` edge in
 * `core.record_links`, and the tab and the chip then read the linked job like a job made from the
 * deal. A job of another client cannot be linked.
 *
 * F-202: the tab names the deal's account only to people who can open that account.
 *
 * The org, boards and Pulse rows are throwaway and removed afterwards. Skipped when the database,
 * the pulse schema or `core.record_links` is not up.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';
import { linkableDealJobs, wonNoJobParts } from '@/lib/pulse-links';

async function pulseInstalled(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      "select to_regclass('pulse.jobs') is not null and to_regclass('core.record_links') is not null and to_regclass('pulse.job_stats') is not null as ok",
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await pulseInstalled();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe('linkableDealJobs', () => {
  it('keeps the open jobs of the client that the deal does not have yet, once each', () => {
    const jobs = [
      { id: 'a', status: 'active' },
      { id: 'b', status: 'completed' },
      { id: 'c', status: 'planned' },
      { id: 'a', status: 'active' },
      { id: 'd', status: 'on_hold' },
    ];
    expect(linkableDealJobs(jobs, [{ id: 'c' }]).map((job) => job.id)).toEqual(['a', 'd']);
    expect(linkableDealJobs([], [])).toEqual([]);
  });

  it('the won deal chip asks to link the job that exists before offering a new one', () => {
    expect(wonNoJobParts([{ number: 'J-1003' }])).toEqual(['Won', 'Link J-1003']);
    expect(wonNoJobParts([{ number: 'J-1003' }, { number: 'J-1004' }])).toEqual(['Won', 'Link a Pulse job']);
    expect(wonNoJobParts([])).toEqual(['Won, no Pulse job yet', 'New job']);
  });
});

describe.skipIf(!available)('linking a Pulse job to a deal (integration)', async () => {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createItem } = await import('../items');
  const { getItemPulse, linkDealPulseJob } = await import('../pulse-bridge');
  type Ctx = Awaited<ReturnType<typeof ctxFor>>;

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let owner: Ctx, rep: Ctx, onBoard: Ctx;
  let workspaceId: string;
  let accountsBoard: string;
  let accountId: string;
  let dealId: string;
  let jobId: string;
  let otherJobId: string;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      { key: 'pulselink', users: { owner: 'owner', rep: 'member', onBoard: 'member' } },
    ]);
    org = fixture.orgs.pulselink as TestOrg;
    owner = await ctxFor(org, 'owner');
    rep = await ctxFor(org, 'rep');
    onBoard = await ctxFor(org, 'onBoard');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    workspaceId = workspace.id;
    const accounts = await createBoard(owner, {
      workspaceId: workspace.id,
      name: 'Accounts',
      templateId: 'crm-accounts',
      privacy: 'main',
      withSampleData: false,
    });
    const deals = await createBoard(owner, {
      workspaceId: workspace.id,
      name: 'Deals',
      templateId: 'crm-deals',
      privacy: 'main',
      withSampleData: false,
    });
    accountsBoard = accounts.id;
    accountId = (await createItem(owner, accounts.id, { name: 'The Glow Co.' })).id;
    dealId = (await createItem(owner, deals.id, { name: 'Glow Co. fulfillment' })).id;
    await db.execute(
      sql`update crm.items set values = jsonb_set(coalesce(values, '{}'::jsonb), '{account}', ${JSON.stringify({ itemIds: [accountId] })}::jsonb) where id = ${dealId}`,
    );
    const one = <T>(rows: unknown) => (rows as { rows: T[] }).rows[0] as T;
    const site = one<{ id: string }>(
      await db.execute(
        sql`insert into pulse.sites (org_id, code, name, timezone) values (${org.orgId}, 'MAIN', 'Main', 'America/Chicago') returning id::text as id`,
      ),
    );
    const type = one<{ id: string }>(
      await db.execute(
        sql`insert into pulse.job_types (org_id, code, name) values (${org.orgId}, 'FUL', 'Fulfillment') returning id::text as id`,
      ),
    );
    const glow = one<{ id: string }>(
      await db.execute(
        sql`insert into pulse.clients (org_id, code, name, crm_account_item_id) values (${org.orgId}, 'GLOW', 'The Glow Co.', ${accountId}) returning id::text as id`,
      ),
    );
    const other = one<{ id: string }>(
      await db.execute(
        sql`insert into pulse.clients (org_id, code, name) values (${org.orgId}, 'OTHR', 'Someone else') returning id::text as id`,
      ),
    );
    const job = (client: string, number: string) =>
      db.execute(
        sql`insert into pulse.jobs (org_id, number, name, client_id, job_type_id, site_id, status) values (${org.orgId}, ${number}, ${`Job ${number}`}, ${client}, ${type.id}, ${site.id}, 'active') returning id::text as id`,
      );
    jobId = one<{ id: string }>(await job(glow.id, 'J-1003')).id;
    otherJobId = one<{ id: string }>(await job(other.id, 'J-2001')).id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (org) {
      await db.execute(sql`delete from core.record_links where org_id = ${org.orgId}`).catch(() => undefined);
      await db.execute(sql`delete from pulse.jobs where org_id = ${org.orgId}`).catch(() => undefined);
      await db.execute(sql`delete from pulse.clients where org_id = ${org.orgId}`).catch(() => undefined);
      await db
        .execute(sql`delete from crm.customer_links where org_id = ${org.orgId}`)
        .catch(() => undefined);
      await db.execute(sql`delete from core.customers where org_id = ${org.orgId}`).catch(() => undefined);
      await db.execute(sql`delete from pulse.job_types where org_id = ${org.orgId}`).catch(() => undefined);
      await db
        .execute(sql`delete from pulse.member_roles where org_id = ${org.orgId}`)
        .catch(() => undefined);
      await db.execute(sql`delete from pulse.sites where org_id = ${org.orgId}`).catch(() => undefined);
    }
    await fixture?.cleanup();
  });

  it('offers the client job to link instead of only a new job', async () => {
    const tab = await getItemPulse(owner, dealId);
    expect(tab.available).toBe(true);
    expect(tab.jobs).toEqual([]);
    expect(tab.linkableJobs.map((job) => job.number)).toEqual(['J-1003']);
  });

  it('refuses a job of another client', async () => {
    await expect(linkDealPulseJob(owner, dealId, otherJobId)).rejects.toThrow(
      "Pick an open Pulse job of this deal's client.",
    );
  });

  it('links the job, and the deal then reads it as its job', async () => {
    const linked = await linkDealPulseJob(owner, dealId, jobId);
    expect(linked.jobNumber).toBe('J-1003');
    const tab = await getItemPulse(owner, dealId);
    expect(tab.jobs.map((job) => job.number)).toEqual(['J-1003']);
    expect(tab.linkableJobs).toEqual([]);
    await expect(linkDealPulseJob(owner, dealId, jobId)).rejects.toThrow(
      'That job is already linked to this deal.',
    );
  });

  it('names the account only for people who can open it (F-202)', async () => {
    const ACCOUNT = 'The Glow Co.';
    await db.execute(sql`update crm.boards set privacy = 'private' where id = ${accountsBoard}`);
    await db.execute(
      sql`insert into crm.board_members (org_id, board_id, user_id) values (${org.orgId}, ${accountsBoard}, ${onBoard.userId})`,
    );
    for (const { userId } of [rep, onBoard])
      await db.execute(
        sql`insert into pulse.member_roles (org_id, user_id, role) values (${org.orgId}, ${userId}, 'manager')`,
      );
    const names = async (ctx: Ctx) => {
      const tab = await getItemPulse(ctx, dealId);
      return [tab.deal?.accountName, ...tab.jobs.map((job) => job.clientName)];
    };
    expect(await names(owner)).toEqual([ACCOUNT, ACCOUNT]);
    expect(await names(onBoard)).toEqual([ACCOUNT, ACCOUNT]);
    const seen = await getItemPulse(rep, dealId);
    expect(seen.jobs.map((job) => job.number)).toEqual(['J-1003']);
    expect(JSON.stringify(seen)).not.toContain(ACCOUNT);
    // The rule follows the client of each job, not the account the deal has now.
    const setAccounts = (ids: string[]) =>
      db.execute(
        sql`update crm.items set values = jsonb_set(values, '{account}', ${JSON.stringify({ itemIds: ids })}::jsonb) where id = ${dealId}`,
      );
    const open = await createBoard(owner, {
      workspaceId,
      name: 'Open accounts',
      templateId: 'crm-accounts',
      privacy: 'main',
      withSampleData: false,
    });
    const openId = (await createItem(owner, open.id, { name: 'Someone else' })).id;
    await db.execute(
      sql`update pulse.clients set crm_account_item_id = ${openId} where org_id = ${org.orgId} and code = 'OTHR'`,
    );
    await db.execute(sql`
      insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation)
      values (${org.orgId}, 'crm_deal', ${dealId}, 'pulse_job', ${otherJobId}, 'related')`);
    const clients = async (ctx: Ctx) =>
      Object.fromEntries((await getItemPulse(ctx, dealId)).jobs.map((job) => [job.number, job.clientName]));
    for (const accounts of [[], [openId], [accountId, openId]]) {
      await setAccounts(accounts);
      expect(await clients(rep)).toEqual({ 'J-1003': null, 'J-2001': 'Someone else' });
      expect(await clients(owner)).toEqual({ 'J-1003': ACCOUNT, 'J-2001': 'Someone else' });
    }
    // Known only through the shared customer of the account.
    const customer = randomUUID();
    await db.execute(
      sql`insert into core.customers (id, org_id, code, name) values (${customer}, ${org.orgId}, 'GLOW', ${ACCOUNT})`,
    );
    await db.execute(
      sql`insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values (${org.orgId}, ${accountsBoard}, ${accountId}, ${customer})`,
    );
    await db.execute(
      sql`update pulse.clients set crm_account_item_id = null, core_customer_id = ${customer} where org_id = ${org.orgId} and code = 'GLOW'`,
    );
    await setAccounts([]);
    expect(await clients(rep)).toEqual({ 'J-1003': null, 'J-2001': 'Someone else' });
    expect(await clients(owner)).toEqual({ 'J-1003': ACCOUNT, 'J-2001': 'Someone else' });
    // A client with no account of its own follows the accounts of the deal, archived ones too.
    await db.execute(
      sql`update pulse.clients set core_customer_id = null where org_id = ${org.orgId} and code = 'GLOW'`,
    );
    await setAccounts([accountId]);
    await db.execute(sql`update crm.items set archived_at = now() where id = ${accountId}`);
    expect(await clients(rep)).toEqual({ 'J-1003': null, 'J-2001': 'Someone else' });
    expect(await clients(owner)).toEqual({ 'J-1003': ACCOUNT, 'J-2001': 'Someone else' });
    await db.execute(sql`update crm.items set archived_at = null where id = ${accountId}`);
    await db.execute(
      sql`update pulse.clients set crm_account_item_id = ${accountId} where org_id = ${org.orgId} and code = 'GLOW'`,
    );
    // A job that is not linked yet says no more.
    await db.execute(sql`delete from core.record_links where org_id = ${org.orgId}`);
    const unlinked = await getItemPulse(rep, dealId);
    expect(unlinked.linkableJobs.map((job) => job.number)).toEqual(['J-1003']);
    expect(JSON.stringify(unlinked)).not.toContain(ACCOUNT);
  });
});
