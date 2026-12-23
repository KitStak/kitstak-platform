import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { requestOrder, fulfillOrder } from './order-requests';
import { queryRows, type Executor } from './programs/executor';
import { createTestOrg, seedGloveFixture, type TestOrg, TEST_DATABASE_URL } from './programs/test-support';
import { tenantSettings } from './tenant-settings';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && (!['localhost', '127.0.0.1'].includes(new URL(url).hostname) || url !== TEST_DATABASE_URL))
  throw Error('Disposable local database required');

async function seedDeal(a: TestOrg, customer: string) {
  const org = a.orgId;
  const workspace = randomUUID();
  await a.query("insert into crm.workspaces(id,org_id,name,position) values($1,$2,'Sales','a0')", [
    workspace,
    org,
  ]);
  async function item(kind: 'accounts' | 'deals', values: Record<string, unknown>) {
    const board = randomUUID(),
      group = randomUUID(),
      id = randomUUID();
    await a.query(
      "insert into crm.boards(id,org_id,workspace_id,name,kind,position) values($1,$2,$3,'Sales',$4,'a0')",
      [board, org, workspace, kind],
    );
    await a.query("insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Open','a0')", [
      group,
      org,
      board,
    ]);
    if (kind === 'deals')
      await a.query(
        `insert into crm.columns(org_id,board_id,key,title,type,settings,position)
   values($1,$2,'stage','Stage','status','{"labels":[{"id":"won","name":"Won","isDone":true}]}','a0')`,
        [org, board],
      );
    await a.query(
      "insert into crm.items(id,org_id,board_id,group_id,name,position,values) values($1,$2,$3,$4,'Demo','a0',$5::jsonb)",
      [id, org, board, group, values],
    );
    return { id, board };
  }
  const account = await item('accounts', {});
  await a.query(
    'insert into crm.customer_links(core_customer_id,org_id,board_id,item_id) values($1,$2,$3,$4)',
    [customer, org, account.board, account.id],
  );
  const deal = await item('deals', { stage: { labelId: 'won' }, account: { itemIds: [account.id] } });
  return { sourceId: deal.id };
}
async function seedBuild(a: TestOrg, customer: string) {
  const { programId: containerId, statusTodo, variants } = await seedGloveFixture(a);
  const sourceId = randomUUID();
  await a.query('update pm.projects set crm_customer_id=$1 where id=$2', [customer, containerId]);
  await a.tx(async (client) => {
    await client.query(
      "insert into pm.tasks(id,org_id,project_id,number,title,status_id,position,kind) values($1,$2,$3,1,'Build',$4,'a1','build')",
      [sourceId, a.orgId, containerId, statusTodo],
    );
    await client.query(
      "insert into pm.builds(task_id,org_id,container_id,program_id,variant_id,build_date,planned_qty,built_qty,planned_from) values($1,$2,$3,$3,$4,current_date,5,0,'schedule')",
      [sourceId, a.orgId, containerId, Object.values(variants)[0]],
    );
  });
  return { containerId, sourceId };
}

it.skipIf(!url).each(['build', 'deal'] as const)(
  'issues and consumes a %s request with restricted source and warehouse roles',
  async (source) => {
    const a = await createTestOrg('service-order');
    try {
      const { orgId, userId } = a,
        customerId = randomUUID();
      await a.query("insert into core.customers(id,org_id,name,code) values($1,$2,'Demo','X')", [
        customerId,
        orgId,
      ]);
      const req = {
        orgId,
        userId,
        customerId,
        source,
        ...(await (source === 'deal' ? seedDeal : seedBuild)(a, customerId)),
      };
      function scoped<T>(app: 'crm' | 'projects' | 'wms', work: (tx: Executor) => Promise<T>, scope = orgId) {
        return a.db.transaction(async (tx) => {
          await tx.execute(sql.raw('SET LOCAL SESSION AUTHORIZATION kitstak_' + app));
          await tx.execute(tenantSettings(scope));
          return work(tx);
        });
      }
      const issue = () => scoped(source === 'deal' ? 'crm' : 'projects', (tx) => requestOrder(tx, req));
      const ticket = await issue();
      expect(ticket?.issued).toBe(true);
      if (source === 'build') {
        const map = async (kit: string | null) =>
          a.query(
            `update pm.program_variants set wms_product_id=$1
         where id=(select variant_id from pm.builds where task_id=$2)`,
            [kit, req.sourceId],
          );
        await map('reassigned-kit');
        const wrong = vi.fn(async () => ({ id: randomUUID() }));
        expect(
          await scoped('wms', (tx) =>
            fulfillOrder(tx, { orgId, userId }, source, ticket!.id, customerId, wrong),
          ),
        ).toBeNull();
        expect(wrong).not.toHaveBeenCalled();
        await map(null);
      } else {
        await a.query(
          "insert into crm.commercial_quotes(org_id,deal_id,customer_id,title,total_cents,currency,approved_by) values($1,$2,$3,'Sample',1250,'USD',$4)",
          [orgId, req.sourceId, customerId, userId],
        );
        const read = (tx: Executor) =>
          queryRows(
            tx,
            sql`select title,customer_name from crm.commercial_quotes where deal_id=${req.sourceId} for share`,
          );
        expect(await scoped('projects', read)).toEqual([{ title: 'Sample', customer_name: null }]);
        expect(await scoped('projects', read, randomUUID())).toEqual([]);
        await expect(
          scoped('projects', (tx) => queryRows(tx, sql`select total_cents from crm.commercial_quotes`)),
        ).rejects.toMatchObject({ cause: { code: '42501' } });
        await expect(
          scoped('projects', (tx) => queryRows(tx, sql`update crm.commercial_quotes set id=id`)),
        ).rejects.toMatchObject({ cause: { code: '42501' } });
      }
      const create = vi.fn(async () => ({ id: randomUUID() }));
      const consume = (tx: Executor) =>
        fulfillOrder(tx, { orgId, userId }, source, ticket!.id, customerId, create);
      expect(await scoped('wms', consume, randomUUID())).toBeNull();
      expect(create).not.toHaveBeenCalled();
      if (source === 'deal') {
        // Check both issuance and redemption after a board is removed or repurposed.
        for (const kind of ['deals', 'accounts']) {
          for (const column of ['deleted_at', 'archived_at']) {
            await a.query(`update crm.boards set ${column}=now() where org_id=$1 and kind=$2`, [orgId, kind]);
            expect(await scoped('wms', consume)).toBeNull();
            expect(await issue()).toBeNull();
            await a.query(`update crm.boards set ${column}=null where org_id=$1 and kind=$2`, [orgId, kind]);
          }
          await a.query("update crm.boards set kind='contacts' where org_id=$1 and kind=$2", [orgId, kind]);
          expect(await scoped('wms', consume)).toBeNull();
          await a.query("update crm.boards set kind=$2 where org_id=$1 and kind='contacts'", [orgId, kind]);
        }
        await expect(
          scoped('wms', (tx) => queryRows(tx, sql`update crm.boards set id=id`)),
        ).rejects.toMatchObject({ cause: { code: '42501' } });
        expect(create).not.toHaveBeenCalled();
      }
      const record = await scoped('wms', consume);
      expect(record?.id).toBeTruthy();
      expect(await scoped('wms', consume)).toBeNull();
      expect(create).toHaveBeenCalledTimes(1);
      if (source === 'build')
        expect(create).toHaveBeenCalledWith({ kitProductId: null, coreItemId: null, remainingUnits: 5 });
      expect(await issue()).toMatchObject({ issued: false, target_id: record!.id });
      expect(
        await a.query('select to_id from core.record_links where org_id=$1 and from_id=$2', [
          orgId,
          req.sourceId,
        ]),
      ).toEqual([{ to_id: record!.id }]);
      const update =
        source === 'build'
          ? sql`update pm.builds set task_id=task_id where task_id=${req.sourceId} returning task_id`
          : sql`update crm.items set id=id where id=${req.sourceId} returning id`;
      await expect(scoped('wms', (tx) => queryRows(tx, update))).rejects.toMatchObject({
        cause: { code: '42501' },
      });
      if (source === 'build') {
        await expect(
          scoped('projects', (tx) =>
            queryRows(tx, sql`update core.member set id=id where user_id=${userId}`),
          ),
        ).rejects.toMatchObject({ cause: { code: '42501' } });
      }
    } finally {
      await a.destroy();
    }
  },
);
