import { it, expect } from 'vitest';
import pg from 'pg';
import { completeProgramCustomers } from './program-customers';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from './programs/test-support';

it.skipIf(!(await databaseReady(['pm.projects', 'crm.items', 'core.record_links'])))(
  'reconciles only explicit live account links once and only in the source organization',
  async () => {
    const a = await createTestOrg('late-program'),
      other = await createTestOrg('other-program');
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    const [org, w, b, g, i, c, p] = [a.orgId, ...Array.from({ length: 6 }, () => crypto.randomUUID())] as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    try {
      await client.connect();
      await client.query('begin');
      const q = async (sql: string, params: string[]) => (await client.query(sql, params)).rows;
      await q("insert into crm.workspaces(org_id,id,name,position) values($1,$2,'Fixture','a1')", [org, w]);
      await q(
        "insert into crm.boards(org_id,id,workspace_id,kind,name,position) values($1,$2,$3,'accounts','Customers','a1')",
        [org, b, w],
      );
      await q("insert into crm.groups(org_id,id,board_id,title,position) values($1,$2,$3,'Group','a1')", [
        org,
        g,
        b,
      ]);
      await q(
        "insert into crm.items(org_id,id,board_id,group_id,name,position) values($1,$2,$3,$4,'Cypress','a1')",
        [org, i, b, g],
      );
      await q("insert into core.customers(org_id,id,code,name) values($1,$2,'CY','Cypress')", [org, c]);
      await q(
        "insert into pm.projects(org_id,id,kind,key,name,position) values($1,$2,'program','CY','Cypress','a1')",
        [org, p],
      );
      await q(
        "insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values($1,'pm_program',$2,'crm_account',$3,'belongs_to')",
        [org, p, i],
      );
      expect(await completeProgramCustomers(client, org)).toBe(0);
      await q(
        'insert into crm.customer_links(org_id,board_id,item_id,core_customer_id) values($1,$2,$3,$4)',
        [org, b, i, c],
      );
      expect(await completeProgramCustomers(client, other.orgId)).toBe(0);
      expect(await q('select crm_customer_id from pm.projects where id=$1', [p])).toEqual([
        { crm_customer_id: null },
      ]);
      // Preserve a different customer, even when the account points to a live one.
      const chosen = crypto.randomUUID();
      await q("insert into core.customers(org_id,id,code,name) values($1,$2,'DIFF','Other')", [org, chosen]);
      await q('update pm.projects set crm_customer_id=$2 where id=$1', [p, chosen]);
      expect(await completeProgramCustomers(client, org)).toBe(0);
      expect(await q('select crm_customer_id from pm.projects where id=$1', [p])).toEqual([
        { crm_customer_id: chosen },
      ]);
      await q('update pm.projects set crm_customer_id=null where id=$1', [p]);
      const second = crypto.randomUUID();
      await q(
        "insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values($1,'pm_program',$2,'crm_account',$3,'belongs_to')",
        [org, p, second],
      );
      expect(await completeProgramCustomers(client, org)).toBe(0);
      await q('delete from core.record_links where org_id=$1 and from_id=$2 and to_id=$3', [org, p, second]);
      await q(
        "insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values($1,'pm_program',$2,'core_customer',$3,'belongs_to')",
        [org, p, chosen],
      );
      expect(await completeProgramCustomers(client, org)).toBe(0);
      await q('delete from core.record_links where org_id=$1 and from_id=$2 and to_id=$3', [org, p, chosen]);
      await q('update crm.items set archived_at=now() where id=$1', [i]);
      expect(await completeProgramCustomers(client, org)).toBe(0);
      await q('update crm.items set archived_at=null where id=$1', [i]);
      expect(await completeProgramCustomers(client, org)).toBe(1);
      expect(await completeProgramCustomers(client, org)).toBe(0);
      expect(
        await q(
          "select p.crm_customer_id from pm.projects p join core.record_links l on p.id::text=l.from_id and p.crm_customer_id::text=l.to_id and p.org_id=l.org_id where p.id=$1 and l.to_type='core_customer'",
          [p],
        ),
      ).toEqual([{ crm_customer_id: c }]);
    } finally {
      await client.query('rollback');
      await client.end();
      await a.destroy();
      await other.destroy();
    }
  },
);
