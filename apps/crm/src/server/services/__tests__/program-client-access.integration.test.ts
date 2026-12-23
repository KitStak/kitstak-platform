/**
 * F-200: the Programs tab of a deal names an account (the client of a program, and the account of the
 * deal) only to people who can open that account, as the deal's own account column does.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

async function programsInstalled(): Promise<boolean> {
  if (!(await databaseAvailable())) return false;
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 1_500,
  });
  try {
    await client.connect();
    const result = await client.query<{ ok: boolean }>(
      "select to_regclass('pm.program_settings') is not null and to_regclass('core.record_links') is not null as ok",
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await programsInstalled();
if (process.env.CI && !available) throw new Error('The program tables are needed in CI.');
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!available)('the client of a program on a deal (integration)', async () => {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createItem } = await import('../items');
  const { getItemPrograms } = await import('../programs-bridge');
  type Ctx = Awaited<ReturnType<typeof ctxFor>>;

  const ACCOUNT = 'Quiet Holdings';
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let owner: Ctx, rep: Ctx, onBoard: Ctx;
  let dealId: string;
  let accountsBoard: string;
  let accountId: string;
  const programId = randomUUID();

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      { key: 'progclient', users: { owner: 'owner', rep: 'member', onBoard: 'member' } },
    ]);
    org = fixture.orgs.progclient as TestOrg;
    owner = await ctxFor(org, 'owner');
    rep = await ctxFor(org, 'rep');
    onBoard = await ctxFor(org, 'onBoard');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    const board = (name: string, templateId: 'crm-accounts' | 'crm-deals', privacy: 'main' | 'private') =>
      createBoard(owner, { workspaceId: workspace.id, name, templateId, privacy, withSampleData: false });
    accountsBoard = (await board('Accounts', 'crm-accounts', 'private')).id;
    const deals = await board('Deals', 'crm-deals', 'main');
    accountId = (await createItem(owner, accountsBoard, { name: ACCOUNT })).id;
    dealId = (await createItem(owner, deals.id, { name: 'Glove kitting' })).id;
    await db.execute(
      sql`update crm.items set values = jsonb_set(coalesce(values, '{}'::jsonb), '{account}', ${JSON.stringify({ itemIds: [accountId] })}::jsonb) where id = ${dealId}`,
    );
    await db.execute(
      sql`insert into crm.board_members (org_id, board_id, user_id) values (${org.orgId}, ${accountsBoard}, ${onBoard.userId})`,
    );
    await db.execute(
      sql`insert into pm.projects (id, org_id, key, name, kind, status, visibility, position) values (${programId}, ${org.orgId}, 'GLOVE', 'Glove kitting', 'program', 'active', 'org', 'a0')`,
    );
    await db.execute(sql`
      insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation, cached_title)
      values (${org.orgId}, 'pm_program', ${programId}, 'crm_account', ${accountId}, 'belongs_to', ${ACCOUNT}),
             (${org.orgId}, 'pm_program', ${programId}, 'crm_deal', ${dealId}, 'created_from', 'Glove kitting')`);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!org) return;
    await db.execute(sql`delete from core.record_links where org_id = ${org.orgId}`);
    await db.execute(sql`delete from pm.projects where org_id = ${org.orgId}`);
    await db.execute(sql`delete from crm.customer_links where org_id = ${org.orgId}`);
    await db.execute(sql`delete from core.customers where org_id = ${org.orgId}`);
    await fixture.cleanup();
  });

  it.each([
    ['the owner', () => owner],
    ['a member of the accounts board', () => onBoard],
  ])('names the account for %s', async (_who, ctx) => {
    const seen = await getItemPrograms(ctx(), dealId);
    expect(seen.programs.map((program) => [program.key, program.customerName])).toEqual([['GLOVE', ACCOUNT]]);
    expect(seen.deal?.accountName).toBe(ACCOUNT);
  });

  it('lists the program without the account for a person who cannot open the account', async () => {
    const seen = await getItemPrograms(rep, dealId);
    expect(seen.programs.map((program) => [program.key, program.customerName])).toEqual([['GLOVE', null]]);
    expect(seen.deal?.accountName).toBeNull();
    expect(JSON.stringify(seen)).not.toContain(ACCOUNT);
  });

  it('holds when the program names the shared customer of that account', async () => {
    const customer = async (code: string, name: string) => {
      const id = randomUUID();
      await db.execute(
        sql`insert into core.customers (id, org_id, code, name) values (${id}, ${org.orgId}, ${code}, ${name})`,
      );
      return id;
    };
    const shared = await customer('QUIET', ACCOUNT);
    const other = await customer('OTHER', 'Open Trading');
    await db.execute(
      sql`insert into crm.customer_links (org_id, board_id, item_id, core_customer_id) values (${org.orgId}, ${accountsBoard}, ${accountId}, ${shared})`,
    );
    const names = async (ctx: Ctx) =>
      (await getItemPrograms(ctx, dealId)).programs.map((program) => program.customerName);
    await db.execute(sql`update pm.projects set crm_customer_id = ${shared} where id = ${programId}`);
    expect(await names(owner)).toEqual([ACCOUNT]);
    expect(await names(onBoard)).toEqual([ACCOUNT]);
    expect(JSON.stringify(await getItemPrograms(rep, dealId))).not.toContain(ACCOUNT);
    // The deal facts leave these out, and the name stays hidden all the same.
    const second = (await createItem(owner, accountsBoard, { name: 'Second' })).id;
    const states = [
      ['two accounts', { itemIds: [accountId, second] }, null, null],
      ['an archived deal', { itemIds: [accountId] }, dealId, null],
      ['an archived account', { itemIds: [accountId] }, null, accountId],
    ] as const;
    for (const [state, account, archivedDeal, archivedAccount] of states) {
      await db.execute(
        sql`update crm.items set values = jsonb_set(values, '{account}', ${JSON.stringify(account)}::jsonb) where id = ${dealId}`,
      );
      await db.execute(
        sql`update crm.items set archived_at = case when id in (${archivedDeal}::uuid, ${archivedAccount}::uuid) then now() end where id in (${dealId}, ${accountId})`,
      );
      expect(await names(rep), state).toEqual([null]);
      expect(await names(owner), state).toEqual([ACCOUNT]);
    }
    await db.execute(sql`update crm.items set archived_at = null where id in (${dealId}, ${accountId})`);
    // Another customer says nothing about the account of this deal, and stays.
    await db.execute(sql`update pm.projects set crm_customer_id = ${other} where id = ${programId}`);
    expect(await names(rep)).toEqual(['Open Trading']);
  });
});
