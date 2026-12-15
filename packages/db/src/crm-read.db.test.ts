import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { it, expect } from 'vitest';
import { crmRead, singleAccountId, dealAccount, linkedCustomer, dealCents } from './crm-read';
import { createTestOrg, databaseReady } from './programs/test-support';
import { queryRows } from './programs/executor';

it.skipIf(!(await databaseReady(['crm.items'])))(
  'projects the CRM contract in the requested organization only',
  async () => {
    const a = await createTestOrg('crm-reader');
    try {
      for (const project of Object.values(crmRead)) {
        const compiled = new PgDialect().sqlToQuery(project(a.orgId));
        expect(compiled.params).toEqual([a.orgId]);
        expect(compiled.sql).toMatch(/where org_id\s*=\s*\$1::uuid/i);
        expect(
          await queryRows(
            a.db,
            sql`select 1 from ${project(a.orgId)} source where source.org_id <> ${a.orgId}::uuid`,
          ),
        ).toEqual([]);
      }
      const account = crypto.randomUUID();
      for (const ids of [[account], [], [account, crypto.randomUUID()], null, account]) {
        const json = JSON.stringify({ account: { itemIds: ids } });
        expect(await queryRows(a.db, sql`select ${singleAccountId(sql`${json}::jsonb`)} as account`)).toEqual(
          [{ account: Array.isArray(ids) && ids.length === 1 ? account : null }],
        );
      }
      const customer = crypto.randomUUID(),
        item = crypto.randomUUID(),
        board = crypto.randomUUID();
      await a.query("insert into core.customers(id,org_id,name,code) values($1,$2,'Test','TEST')", [
        customer,
        a.orgId,
      ]);
      await a.query(
        'insert into crm.customer_links(org_id,core_customer_id,item_id,board_id) values($1,$2,$3,$4)',
        [a.orgId, customer, item, board],
      );
      const read = (orgId: string) =>
        queryRows(
          a.db,
          sql`select item_id from ${crmRead.customer_links(orgId)} links where core_customer_id=${customer}`,
        );
      expect(await read(a.orgId)).toEqual([{ item_id: item }]);
      expect(await read(crypto.randomUUID())).toEqual([]);
      const workspace = crypto.randomUUID(),
        group = crypto.randomUUID();
      await a.query("insert into crm.workspaces(org_id,id,name,position) values($1,$2,'Fixture','a1')", [
        a.orgId,
        workspace,
      ]);
      await a.query(
        "insert into crm.boards(org_id,id,workspace_id,kind,name,position) values($1,$2,$3,'accounts','Customers','a1')",
        [a.orgId, board, workspace],
      );
      await a.query(
        "insert into crm.groups(org_id,id,board_id,title,position) values($1,$2,$3,'Group','a1')",
        [a.orgId, group, board],
      );
      await a.query(
        "insert into crm.items(org_id,id,board_id,group_id,name,position) values($1,$2,$3,$4,'Fixture','a1')",
        [a.orgId, item, board, group],
      );
      const resolve = (org: string, ids: unknown, actor = a.userId) =>
        queryRows(
          a.db,
          sql`select ${linkedCustomer(org, sql`a.id`, sql`a.board_id`)} as customer
        from (select ${JSON.stringify({ account: { itemIds: ids } })}::jsonb as values) i
        join lateral ${dealAccount(org, sql`i.values`, actor)} a on true`,
        );
      expect(await resolve(a.orgId, [item])).toEqual([{ customer }]);
      expect(await resolve(crypto.randomUUID(), [item])).toEqual([]);
      const viewer = await a.addUser('viewer'),
        guest = await a.addUser('guest');
      await a.query("update crm.workspaces set kind='open' where id=$1", [workspace]);
      await a.query("update crm.boards set privacy='main' where id=$1", [board]);
      expect(await resolve(a.orgId, [item], viewer)).toEqual([{ customer }]);
      expect(await resolve(a.orgId, [item], guest)).toEqual([]);
      await a.query("update crm.workspaces set kind='closed' where id=$1", [workspace]);
      expect(await resolve(a.orgId, [item], viewer)).toEqual([]);
      await a.query('insert into crm.workspace_members(org_id,workspace_id,user_id) values($1,$2,$3)', [
        a.orgId,
        workspace,
        viewer,
      ]);
      expect(await resolve(a.orgId, [item], viewer)).toEqual([{ customer }]);
      await a.query("update crm.boards set privacy='private' where id=$1", [board]);
      expect(await resolve(a.orgId, [item], viewer)).toEqual([]);
      expect(await resolve(a.orgId, [item])).toEqual([{ customer }]);
      await a.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        a.orgId,
        board,
        guest,
      ]);
      expect(await resolve(a.orgId, [item], guest)).toEqual([{ customer }]);
      await a.query("update core.member set role='deactivated:guest' where user_id=$1", [guest]);
      expect(await resolve(a.orgId, [item], guest)).toEqual([]);
      for (const ids of [[], [item, item], [item, account], item, null])
        expect(await resolve(a.orgId, ids)).toEqual([]);
      await a.query('update crm.customer_links set board_id=$1 where org_id=$2', [
        crypto.randomUUID(),
        a.orgId,
      ]);
      expect(await resolve(a.orgId, [item])).toEqual([{ customer: null }]);
      await a.query('update crm.boards set archived_at=now() where id=$1', [board]);
      expect(await resolve(a.orgId, [item])).toEqual([]);
      await a.query("update crm.boards set archived_at=null, kind='deals' where id=$1", [board]);
      expect(await resolve(a.orgId, [item])).toEqual([]);
      for (const [amount, cents] of [
        ['-1.005', '-101'],
        ['1.005', '101'],
        ['90071992547409.91', '9007199254740991'],
        ['90071992547409.92', null],
        ['9'.repeat(1000), null],
        ['bad', null],
      ]) {
        const json = JSON.stringify({ deal_value: { amount } });
        expect(await queryRows(a.db, sql`select ${dealCents(sql`${json}::jsonb`)} as cents`)).toEqual([
          { cents },
        ]);
      }
    } finally {
      await a.destroy();
    }
  },
);
