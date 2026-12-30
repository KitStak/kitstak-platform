import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { tenantSettings } from '@kitstak/db/tenant-settings';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));

vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 });
const ready = await databaseReady(['crm.commercial_quotes', 'core.capability_settings', 'pm.projects']);
describe.skipIf(!ready)('an approved commercial quote is converted only by its approver', () => {
  let org: TestOrg, owner: DomainContext, other: DomainContext;
  const workspace = randomUUID(),
    customer = randomUUID(),
    quote = randomUUID(),
    deal = randomUUID(),
    account = randomUUID();
  beforeAll(async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    org = await createTestOrg('quote-project');
    owner = await org.member('owner');
    other = await org.member('owner');
    const id = org.orgId;
    await org.query("insert into crm.workspaces(id,org_id,name,position) values($1,$2,'Sales','a0')", [
      workspace,
      id,
    ]);
    await org.query("insert into core.customers(id,org_id,name,code) values($1,$2,'Example','DEMO')", [
      customer,
      id,
    ]);
    for (const [kind, item] of [
      ['accounts', account],
      ['deals', deal],
    ]) {
      const board = randomUUID(),
        group = randomUUID();
      await org.query(
        "insert into crm.boards(id,org_id,workspace_id,name,kind,position) values($1,$2,$3,'Sales',$4,'a0')",
        [board, id, workspace, kind],
      );
      await org.query(
        "insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Open','a0')",
        [group, id, board],
      );
      await org.query(
        "insert into crm.items(id,org_id,board_id,group_id,name,position,values) values($1,$2,$3,$4,'Deal','a0',$5::jsonb)",
        [item, id, board, group, kind === 'accounts' ? {} : { account: { itemIds: [account] } }],
      );
      if (kind === 'accounts')
        await org.query(
          'insert into crm.customer_links(core_customer_id,org_id,board_id,item_id) values($1,$2,$3,$4)',
          [customer, id, board, item],
        );
    }
    await org.query(
      "insert into crm.commercial_quotes(id,org_id,deal_id,customer_id,title,total_cents,currency,approved_by) values($1,$2,$3,$4,'Approved',57250,'USD',$5)",
      [quote, id, deal, customer, owner.userId],
    );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });
  const restricted = process.env.TENANT_TEST_DATABASE_URL;
  it.skipIf(!restricted)(
    'authorizes the owner and reads the source under restricted service roles',
    async () => {
      if (
        restricted !== TEST_DATABASE_URL ||
        !['127.0.0.1', 'localhost'].includes(new URL(TEST_DATABASE_URL).hostname)
      )
        throw Error('Disposable local database required');
      const { db } = await import('@/server/db');
      const { assertCrmReference } = await import('@/server/integrations/crm');
      const { approvedProjectSource, setSalesWorkflow } = await import('@kitstak/db/sales-workflows');
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local session authorization kitstak_portal`);
        await tx.execute(tenantSettings(org.orgId));
        await setSalesWorkflow(tx, org.orgId, owner.userId, 'crm.quotes.projects', true);
        await setSalesWorkflow(tx, org.orgId, owner.userId, 'crm.quotes.projects', false);
      });
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local session authorization kitstak_projects`);
        await tx.execute(tenantSettings(org.orgId));
        await assertCrmReference(tx, owner, deal, 'crm_item');
        expect(await approvedProjectSource(tx, org.orgId, owner.userId, quote)).toMatchObject({
          title: 'Approved',
        });
      });
    },
  );
  it('checks opt-in, source actor, current grants, revision and idempotent confirmation', async () => {
    const { quoteProject } = await import('./quote-project');
    const { db } = await import('@/server/db');
    const { setSalesWorkflow } = await import('@kitstak/db/sales-workflows');
    const opt = (on: boolean) => setSalesWorkflow(db, org.orgId, owner.userId, 'crm.quotes.projects', on);
    await expect(quoteProject(owner, quote)).rejects.toThrow();
    await opt(true);
    await expect(quoteProject(other, quote)).rejects.toThrow();
    await expect(quoteProject({ ...owner, assignments: [] }, quote)).rejects.toThrow();
    const before = await quoteProject(owner, quote);
    expect(before).toMatchObject({ title: 'Approved', customer: 'Example', key: null });
    await org.query("update crm.items set name='Edited',updated_at=now() where id=$1", [deal]);
    await expect(quoteProject(owner, quote, before.revision)).rejects.toThrow('changed');
    const current = await quoteProject(owner, quote);
    await opt(false);
    await expect(quoteProject(owner, quote, current.revision)).rejects.toThrow();
    await opt(true);
    await org.query(
      "insert into core.capability_settings(org_id,capability,enabled) values($1,'crm.app',false)",
      [org.orgId],
    );
    await expect(quoteProject(owner, quote, current.revision)).rejects.toThrow();
    await org.query("delete from core.capability_settings where org_id=$1 and capability='crm.app'", [
      org.orgId,
    ]);
    expect(await org.query('select id from pm.projects where org_id=$1', [org.orgId])).toHaveLength(0);
    // Outside the allowed network of the CRM the quote reads like one that is not there (F-258).
    const network = (metadata: string | null) =>
      org.query('update core.organization set metadata = $2 where id = $1', [org.orgId, metadata]);
    await network(
      JSON.stringify({
        kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
      }),
    );
    from.address = '198.51.100.7';
    await expect(quoteProject(owner, quote)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(quoteProject(owner, quote, current.revision)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await org.query('select id from pm.projects where org_id=$1', [org.orgId])).toHaveLength(0);
    from.address = '203.0.113.9';
    expect(await quoteProject(owner, quote)).toMatchObject({ title: 'Approved' });
    from.address = null;
    await network(null);
    const create = (id: string) => quoteProject(owner, id, current.revision);
    const [a, b] = await Promise.all([create(quote), create(quote.toUpperCase())]);
    expect(a.key).toBeTruthy();
    expect(b.key).toBe(a.key);
    expect(
      await org.query(
        'select crm_item_id,crm_customer_id,visibility,status from pm.projects where org_id=$1',
        [org.orgId],
      ),
    ).toEqual([{ crm_item_id: deal, crm_customer_id: customer, visibility: 'private', status: 'planning' }]);
    const edges = await org.query<{ id: string }>(
      "select id from core.record_links where org_id=$1 and meta->>'quoteId'=$2",
      [org.orgId, quote],
    );
    expect(edges).toHaveLength(1);
    const { unlinkRecord } = await import('./programs/links');
    await expect(unlinkRecord(owner, edges[0]!.id)).rejects.toThrow('project history');
  });
});
