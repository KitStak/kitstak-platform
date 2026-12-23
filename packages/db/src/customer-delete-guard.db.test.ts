/** T-03 (DB-07, MOD-06). A customer another app points at can be archived, never deleted. */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

const ready = await databaseReady(['core.customers', 'crm.customer_links', 'pm.projects', 'pulse.clients']);
const REFUSED = { code: '23503', constraint: 'customer_still_referenced' };

describe.skipIf(!ready)('customer delete guard', () => {
  it('refuses to delete a customer that a CRM account, a project or a Pulse client uses, and keeps every link', async () => {
    const org = await createTestOrg('cust-guard');
    try {
      const add = async (code: string) =>
        (
          await org.query<{ id: string }>(
            'insert into core.customers(org_id,code,name) values ($1,$2,$2) returning id',
            [org.orgId, code],
          )
        )[0]!.id;
      const [crm, project, pulse, unused] = [
        await add('CRM'),
        await add('PM'),
        await add('PULSE'),
        await add('FREE'),
      ];
      await org.query(
        'insert into crm.customer_links(core_customer_id,org_id,board_id,item_id) values ($1,$2,$3,$4)',
        [crm, org.orgId, randomUUID(), randomUUID()],
      );
      await org.query(
        "insert into pm.projects(org_id,name,key,position,created_by,crm_customer_id) values ($1,'Guard','GRD','a0',$2,$3)",
        [org.orgId, org.userId, project],
      );
      await org.query(
        "insert into pulse.clients(org_id,code,name,core_customer_id) values ($1,'G','Guard',$2)",
        [org.orgId, pulse],
      );

      for (const id of [crm, project, pulse])
        await expect(org.query('delete from core.customers where id=$1', [id])).rejects.toMatchObject(
          REFUSED,
        );
      await expect(
        org.query('delete from core.customers where org_id=$1', [org.orgId]),
      ).rejects.toMatchObject(REFUSED);
      expect(
        await org.query('select count(*)::int as n from core.customers where org_id=$1', [org.orgId]),
      ).toEqual([{ n: 4 }]);
      expect(
        await org.query('select core_customer_id from crm.customer_links where org_id=$1', [org.orgId]),
      ).toEqual([{ core_customer_id: crm }]);
      expect(await org.query('select crm_customer_id from pm.projects where org_id=$1', [org.orgId])).toEqual(
        [{ crm_customer_id: project }],
      );
      expect(
        await org.query('select core_customer_id from pulse.clients where org_id=$1', [org.orgId]),
      ).toEqual([{ core_customer_id: pulse }]);

      // Archiving is the supported path: the row and every pointer stay.
      await org.query('update core.customers set deleted_at=now() where id=$1', [crm]);
      expect(
        await org.query('select deleted_at is not null as archived from core.customers where id=$1', [crm]),
      ).toEqual([{ archived: true }]);
      await expect(org.query('delete from core.customers where id=$1', [crm])).rejects.toMatchObject(REFUSED);
      expect(
        await org.query('select core_customer_id from crm.customer_links where org_id=$1', [org.orgId]),
      ).toEqual([{ core_customer_id: crm }]);

      // A customer nothing points at can still be removed.
      expect(await org.query('delete from core.customers where id=$1 returning id', [unused])).toEqual([
        { id: unused },
      ]);
    } finally {
      await org.destroy();
    }
  });

  it('still lets a whole organization be removed with its customers', async () => {
    const org = await createTestOrg('cust-guard-org');
    try {
      const [customer] = await org.query<{ id: string }>(
        "insert into core.customers(org_id,code,name) values ($1,'C','Kept') returning id",
        [org.orgId],
      );
      await org.query(
        "insert into pulse.clients(org_id,code,name,core_customer_id) values ($1,'C','Kept',$2)",
        [org.orgId, customer!.id],
      );
      await org.query('delete from core.organization where id=$1', [org.orgId]);
      expect(await org.query('select id from core.customers where org_id=$1', [org.orgId])).toEqual([]);
    } finally {
      await org.destroy();
    }
  });
});
