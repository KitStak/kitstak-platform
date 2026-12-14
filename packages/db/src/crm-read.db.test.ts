import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { it, expect } from 'vitest';
import { crmRead } from './crm-read';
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
    } finally {
      await a.destroy();
    }
  },
);
