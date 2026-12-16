import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

const ready = await databaseReady(['core.record_links', 'pm.integration_links', 'pulse.job_links']);

it.skipIf(!ready)('unifies native and Core relationships and prunes only proven orphans', async () => {
  const a = await createTestOrg('link-graph');
  const b = await createTestOrg('other-links');
  try {
    await a.tx(async (client) => {
      await client.query('set transaction isolation level repeatable read');
      const project = crypto.randomUUID();
      const customer = crypto.randomUUID();
      const foreign = crypto.randomUUID();
      const insert = async (org: string, id: string) =>
        client.query(
          "insert into core.customers(org_id,id,code,name,deleted_at) values($1,$2,'CY','Cypress',now())",
          [org, id],
        );
      await insert(a.orgId, customer);
      await insert(b.orgId, foreign);
      await client.query(
        "insert into pm.projects(org_id,id,key,name,position) values($1,$2,'CY','Cypress','a1')",
        [a.orgId, project],
      );
      for (const id of [customer, foreign]) {
        await client.query(
          `insert into pm.integration_links(org_id,project_id,target_type,target_id,created_at)
           values ($1,$2,'core_customer',$3,now()-interval '2 days')`,
          [a.orgId, project, id],
        );
        await client.query('savepoint duplicate');
        await expect(
          client.query(
            `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,updated_at)
           values ($1,'pm_project',$2,'core_customer',$3,now()-interval '2 days')`,
            [a.orgId, project, id],
          ),
        ).rejects.toMatchObject({ code: '23505', constraint: 'link_owners_edge' });
        await client.query('rollback to duplicate');
      }
      const graph = async () => (await client.query('select * from core.link_graph($1)', [a.orgId])).rows;
      const prune = async (id: string) =>
        (await client.query('select core.prune_dead_links($1) n', [id])).rows[0].n;
      expect(await graph()).toHaveLength(2);
      expect(await prune(b.orgId)).toBe(0);
      expect(await prune(a.orgId)).toBe(1);
      expect(await prune(a.orgId)).toBe(0);
      expect(await graph()).toEqual([
        {
          from_type: 'pm_project',
          from_id: project,
          to_type: 'core_customer',
          to_id: customer,
          relation: 'related',
        },
      ]);
      // A new import and an absent warehouse are not evidence of a dead link.
      await client.query(
        `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,updated_at)
        values ($1,'pm_project',$2,'core_customer',$3,now()),
               ($1,'pm_project',$2,'wms_work_order','WO-101',now()-interval '2 days')`,
        [a.orgId, project, foreign],
      );
      expect(await prune(a.orgId)).toBe(0);
      expect(await graph()).toHaveLength(3);
      expect(
        (await client.query('select id from core.customers where id=$1 and org_id=$2', [foreign, b.orgId]))
          .rows,
      ).toEqual([{ id: foreign }]);
    });
  } finally {
    await a.destroy();
    await b.destroy();
  }
});

it.skipIf(!ready)('refuses to prune without a consistent snapshot', async () => {
  const a = await createTestOrg('link-isolation');
  try {
    await expect(a.query('select core.prune_dead_links($1)', [a.orgId])).rejects.toThrow(/stable snapshot/);
  } finally {
    await a.destroy();
  }
});

it.skipIf(!ready)('guards both execution tables and the derived owner index against truncation', async () => {
  const a = await createTestOrg('link-guard');
  try {
    // Inspect the real registrations. Exercise the guard only on a private
    // temporary table, never run a destructive probe on shared app data.
    const guards = await a.query(`select tgrelid::regclass::text as name from pg_trigger
      where tgrelid in ('core.record_links'::regclass,'core.link_owners'::regclass,'pulse.job_links'::regclass)
        and tgfoid='core.reject_link_truncate()'::regprocedure and tgenabled in ('O','A')
        and pg_get_triggerdef(oid) like '% BEFORE TRUNCATE ON % FOR EACH STATEMENT %'
      order by name`);
    expect(guards).toEqual([
      { name: 'core.link_owners' },
      { name: 'core.record_links' },
      { name: 'pulse.job_links' },
    ]);
    await a.tx(async (client) => {
      await client.query('create temporary table guard_probe(id integer) on commit drop');
      await client.query('insert into guard_probe values (1)');
      await client.query(`create trigger preserve_link_pairs before truncate on guard_probe
        for each statement execute function core.reject_link_truncate()`);
      await client.query('savepoint guarded');
      await expect(client.query('truncate pg_temp.guard_probe')).rejects.toMatchObject({ code: '23514' });
      await client.query('rollback to guarded');
      expect((await client.query('select id from pg_temp.guard_probe')).rows).toEqual([{ id: 1 }]);
    });
  } finally {
    await a.destroy();
  }
});

it.skipIf(!ready)(
  'rejects a work order that bypasses the Pulse execution projection by reversing its endpoints',
  async () => {
    const org = await createTestOrg('work-order-direction');
    try {
      await org.tx(async (client) => {
        await client.query('savepoint direct_write');
        await expect(
          client.query(
            "insert into core.record_links(org_id,from_type,from_id,to_type,to_id) values ($1,'wms_work_order','WO-1','pulse_job',$2)",
            [org.orgId, crypto.randomUUID()],
          ),
        ).rejects.toMatchObject({ code: '23514', constraint: 'execution_link_direction' });
        await client.query('rollback to direct_write');
        expect((await client.query('select * from core.link_graph($1)', [org.orgId])).rows).toEqual([]);
      });
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'preserves differently cased warehouse UUIDs but treats opaque codes as case sensitive',
  async () => {
    const org = await createTestOrg('warehouse-identity');
    const warehouse = 'wms_' + org.orgId.replaceAll('-', '');
    try {
      await org.tx(async (client) => {
        await client.query('set transaction isolation level repeatable read');
        await client.query('savepoint warehouse_fixture');
        const id = 'a' + crypto.randomUUID().slice(1);
        const customer = crypto.randomUUID();
        await client.query(`create schema "${warehouse}"`);
        await client.query(`create table "${warehouse}".products(id text primary key)`);
        await client.query(`insert into "${warehouse}".products values ($1),('SKU-a')`, [id.toUpperCase()]);
        await client.query(
          "insert into core.wms_tenants(org_id,schema_name,status) values ($1,$2,'active')",
          [org.orgId, warehouse],
        );
        await client.query("insert into core.customers(org_id,id,code,name) values ($1,$2,'CY','Cypress')", [
          org.orgId,
          customer,
        ]);
        for (const key of [id, 'SKU-a', 'SKU-A']) {
          await client.query(
            `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,updated_at)
          values ($1,'core_customer',$2,'wms_product',$3,now()-interval '2 days')`,
            [org.orgId, customer, key],
          );
        }
        const prune = async () =>
          (await client.query('select core.prune_dead_links($1) n', [org.orgId])).rows[0].n;
        expect(await prune()).toBe(1);
        expect(await prune()).toBe(0);
        const rows = await client.query('select to_id from core.record_links where org_id=$1', [org.orgId]);
        expect(rows.rows.map((row) => row.to_id).sort()).toEqual([id, 'SKU-a'].sort());
        await client.query('rollback to warehouse_fixture');
      });
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'keeps Pulse billing mirrors out of the graph even with an independent related edge',
  async () => {
    const org = await createTestOrg('pulse-mirrors');
    try {
      await org.tx(async (client) => {
        await client.query('savepoint billing_fixture');
        const { id: job } = (
          await client.query(
            `
        with c as (insert into pulse.clients(org_id,code,name) values ($1,'C','Client') returning id),
         t as (insert into pulse.job_types(org_id,code,name) values ($1,'T','Type') returning id),
         s as (insert into pulse.sites(org_id,code,name,timezone) values ($1,'S','Site','UTC') returning id)
        insert into pulse.jobs(org_id,number,name,client_id,job_type_id,site_id)
        select $1,'J','Job',c.id,t.id,s.id from c,t,s returning id`,
            [org.orgId],
          )
        ).rows[0];
        for (const kind of ['pm_program', 'pm_build']) {
          const key = crypto.randomUUID();
          const pair = [org.orgId, kind, key, job];
          const attach = (relation: string) =>
            client.query(
              `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values($1,$2,$3,'pulse_job',$4,$5)`,
              [...pair, relation],
            );
          const graph = async () =>
            (
              await client.query(
                'select relation from core.link_graph($1) where from_type=$2 and from_id=$3 and to_id=$4 order by relation',
                pair,
              )
            ).rows;
          await attach('bills_to');
          if (kind === 'pm_program') await attach('related');
          const mirror = () =>
            client.query(
              `insert into pulse.job_links(org_id,target_type,target_id,job_id)
           values($1,$2,$3,$4) on conflict(job_id,target_type,target_id) do update set imports_time=true`,
              pair,
            );
          await mirror();
          if (kind === 'pm_build') {
            expect(await graph()).toEqual([{ relation: 'bills_to' }]);
            await attach('related');
          }
          await mirror();
          const expected = [{ relation: 'bills_to' }, { relation: 'related' }];
          expect(await graph()).toEqual(expected);
          expect(
            (
              await client.query(
                'select kind as relation from core.link_sources($1) where a_type=$2 or b_type=$2 order by kind',
                [org.orgId, kind],
              )
            ).rows,
          ).toEqual(expected);
          await client.query('delete from pulse.job_links where org_id=$1 and target_type=$2', [
            org.orgId,
            kind,
          ]);
          expect(await graph()).toEqual(expected);
        }
        await client.query('rollback to billing_fixture');
      });
    } finally {
      await org.destroy();
    }
  },
);
