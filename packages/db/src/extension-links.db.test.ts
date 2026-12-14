import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';
it.skipIf(!(await databaseReady(['pulse.items', 'core.entity_sources'])))(
  'stamps only verified Pulse items under the same owner and does not repeat',
  async () => {
    const a = await createTestOrg('extensions'),
      b = await createTestOrg('extension-other');
    try {
      const id = crypto.randomUUID(),
        owner = crypto.randomUUID();
      await a.query("insert into pulse.items(org_id,id,sku,name) values($1,$2,'NEW','New')", [a.orgId, id]);
      await a.query("insert into core.customers(org_id,id,code,name) values($1,$2,'QA','QA')", [
        a.orgId,
        owner,
      ]);
      await a.query('select core.reconcile_identities($1)', [a.orgId]);
      const complete = (org: string) => a.query('select core.complete_extension_links($1) n', [org]);
      expect(await complete(b.orgId)).toEqual([{ n: 0 }]);
      await a.query('update core.items set customer_id=$2 where org_id=$1', [a.orgId, owner]);
      expect(await complete(a.orgId)).toEqual([{ n: 0 }]);
      await a.query('update core.items set customer_id=null where org_id=$1', [a.orgId]);
      expect(await complete(a.orgId)).toEqual([{ n: 1 }]);
      expect(await complete(a.orgId)).toEqual([{ n: 0 }]);
      expect(await a.query('select core_item_id from pulse.items where org_id=$1', [a.orgId])).toEqual([
        { core_item_id: id },
      ]);
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
);

it.skipIf(!(await databaseReady(['core.wms_tenants'])))(
  'keeps equal supplier names separate across clients and refuses same-client guesses',
  async () => {
    const a = await createTestOrg('extension-warehouse');
    const schema = 'wms_' + a.orgId.replaceAll('-', '');
    let created = false;
    try {
      await a.query(`create schema "${schema}"`);
      created = true;
      await a.query(
        `create table "${schema}".vendors(id text primary key,client_id text,vendor_name text,is_active boolean default true)`,
      );
      await a.query("insert into core.wms_tenants(org_id,schema_name,status) values($1,$2,'active')", [
        a.orgId,
        schema,
      ]);
      for (const code of ['AA', 'BB']) {
        const id = crypto.randomUUID();
        await a.query('insert into core.customers(org_id,id,name,code) values($1,$2,$3,$3)', [
          a.orgId,
          id,
          code,
        ]);
        await a.query(`insert into "${schema}".vendors(id,client_id,vendor_name) values($1,$2,'Shared')`, [
          crypto.randomUUID(),
          id,
        ]);
      }
      // The tenant key is the organization. Two active schemas cannot share that key.
      await expect(
        a.query("insert into core.wms_tenants(org_id,schema_name,status) values($1,$2,'active')", [
          a.orgId,
          'wms_' + crypto.randomUUID().replaceAll('-', ''),
        ]),
      ).rejects.toMatchObject({ code: '23505' });
      const run = () => a.query('select core.complete_extension_links($1) n', [a.orgId]);
      expect(await run()).toEqual([{ n: 2 }]);
      expect(await run()).toEqual([{ n: 0 }]);
      await a.query(
        `insert into "${schema}".vendors(id,client_id,vendor_name) select $1,client_id,'Shared' from "${schema}".vendors limit 1`,
        [crypto.randomUUID()],
      );
      expect(await run()).toEqual([{ n: 0 }]);
      expect(
        await a.query('select count(distinct vendor_id)::int n from core.entity_sources where org_id=$1', [
          a.orgId,
        ]),
      ).toEqual([{ n: 2 }]);
      // WMS generates UUIDs. Never invent an identity for malformed legacy data.
      await a.query(
        `insert into "${schema}".vendors(id,client_id,vendor_name)
       select case when code='AA' then 'malformed' else gen_random_uuid()::text end,id::text,'Legacy'
       from core.customers where org_id=$1`,
        [a.orgId],
      );
      await expect(run()).rejects.toMatchObject({ code: '22P02' });
      expect(
        await a.query('select count(*)::int n from core.entity_sources where org_id=$1', [a.orgId]),
      ).toEqual([{ n: 2 }]);
    } finally {
      if (created) await a.query(`drop schema "${schema}" cascade`);
      await a.destroy();
    }
  },
);
