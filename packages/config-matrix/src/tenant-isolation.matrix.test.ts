/** T-06. Exercise real app roles against the migrated CI database. No customer fixtures. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createMatrixOrg,
  deleteMatrixOrg,
  matrixDatabaseReady,
  matrixPool,
  type MatrixOrg,
} from './fixtures';

const pool = matrixPool();
const ready = await matrixDatabaseReady(pool);
if (!ready) await pool.end();

const guards = [
  {
    schema: 'pm',
    table: 'pm.projects',
    columns: 'org_id,key,name,position',
    values: "$1,'QA1','Isolation probe',1",
  },
  {
    schema: 'crm',
    table: 'crm.workspaces',
    columns: 'org_id,name,position',
    values: "$1,'Isolation probe',1",
  },
  { schema: 'pulse', table: 'pulse.settings', columns: 'org_id', values: '$1' },
  { schema: 'crew', table: 'crew.settings', columns: 'org_id', values: '$1' },
  {
    schema: 'ledger',
    table: 'ledger.close_task_templates',
    columns: 'org_id, title',
    values: "$1, 'Isolation probe'",
  },
];

describe.skipIf(!ready)('tenant isolation across guarded apps', () => {
  const orgs: MatrixOrg[] = [];
  it('rejects ambiguous item ownership and checks both parents under the staged CRM role', async () => {
    const client = await pool.connect();
    const script = (name: string) =>
      readFileSync(new URL('../../../deploy/tenant-guards/' + name + '.sql', import.meta.url), 'utf8');
    try {
      await client.query('begin');
      const [a, b] = orgs.map((o) => o.orgId);
      const seed = async (org: string) =>
        (
          await client.query(
            `
        with w as (insert into crm.workspaces(org_id,name,position) values ($1,'Test',1) returning id),
        board as (insert into crm.boards(org_id,workspace_id,name,position) select $1,id,'Test',1 from w returning id),
        g as (insert into crm.groups(org_id,board_id,title,position) select $1,id,'Test',1 from board returning board_id,id),
        c as (insert into crm.items(org_id,board_id,group_id,name,position) select $1,board_id,id,'Test',1 from g returning id),
        i as (insert into core.items(org_id,name,sku) values ($1,'Test','BRIDGE') returning id)
        select c.id crm,i.id master from c,i`,
            [org],
          )
        ).rows[0];
      const x = await seed(a),
        y = await seed(b);
      const migrate = readFileSync(
        new URL('../../db/drizzle/0038_scope_item_links.sql', import.meta.url),
        'utf8',
      );
      // CI migrated the real table already. Exercise the upgrade against an empty
      // pre-0038 copy in this rollback-only transaction, preserving the original.
      await client.query('select org_id from crm.core_item_links limit 0');
      await client.query(`
        alter table crm.core_item_links rename to v015_scoped_links;
        create table crm.core_item_links(core_item_id uuid not null, item_id uuid not null,
          column_key text, primary key(core_item_id,item_id));
        alter table crm.core_item_links enable row level security`);
      const link = 'insert into crm.core_item_links(core_item_id,item_id) values ($1,$2)';
      await client.query(link, [x.master, x.crm]);
      await client.query(link, [y.master, y.crm]);
      await client.query('savepoint bad');
      await client.query(link, [x.master, y.crm]);
      await expect(client.query(migrate)).rejects.toMatchObject({ code: '23514' });
      await client.query('rollback to bad');
      await client.query(migrate);
      await client.query(migrate);
      await client.query(script('stage'));
      await client.query(
        'grant usage on schema crm to crm_app; grant select,insert,update on crm.core_item_links to crm_app; set local role crm_app',
      );
      const read = async () =>
        (
          await client.query('select org_id from crm.core_item_links where core_item_id in ($1,$2)', [
            x.master,
            y.master,
          ])
        ).rows;
      expect(await read()).toEqual([]);
      await client.query("select set_config('crm.org_id',$1,true)", [a]);
      expect(await read()).toEqual([{ org_id: a }]);
      for (const ids of [
        [x.master, y.crm],
        [y.master, x.crm],
      ]) {
        await client.query('savepoint mismatch');
        await expect(
          client.query('insert into crm.core_item_links(org_id,core_item_id,item_id) values($1,$2,$3)', [
            a,
            ...ids,
          ]),
        ).rejects.toMatchObject({ code: '23503' });
        await client.query('rollback to mismatch');
      }
      expect(
        (await client.query('update crm.core_item_links set column_key=$1 where org_id=$2', ['bad', b]))
          .rowCount,
      ).toBe(0);
      expect(
        (
          await client.query("update crm.core_item_links set column_key='owned' where core_item_id=$1", [
            x.master,
          ])
        ).rowCount,
      ).toBe(1);
      await expect(
        client.query('update crm.core_item_links set org_id=$1 where core_item_id=$2', [b, x.master]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('rollback').finally(() => client.release());
    }
  });
  beforeAll(async () => {
    for (const label of ['alpha', 'beta']) orgs.push(await createMatrixOrg(pool, label));
  });
  afterAll(async () => {
    try {
      for (const org of orgs) await deleteMatrixOrg(pool, org);
    } finally {
      await pool.end();
    }
  });

  it('does not allow Ledger to invent a review without a pending delivery in its own workspace', async () => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role ledger_app');
      await client.query("select set_config('ledger.org_id',$1,true)", [orgs[0].orgId]);
      await expect(
        client.query(
          `insert into ledger.workflow_reviews(org_id,event_id,kind,reference,summary,occurred_at)
            values($1,gen_random_uuid(),'shipment.confirmed.v1','unbacked','rejected',now())`,
          [orgs[0].orgId],
        ),
      ).rejects.toMatchObject({
        code: '42501',
        message: expect.stringContaining('ledger_workflow_review_insert'),
      });
    } finally {
      await client.query('rollback').finally(() => client.release());
    }
  });

  for (const { schema, table, columns, values } of guards) {
    for (const end of ['commit', 'rollback']) {
      it(`${schema} clears scope after ${end} on the same connection`, async () => {
        const client = await pool.connect();
        try {
          await client.query('begin');
          await client.query(`select set_config('${schema}.org_id',$1,true)`, [orgs[0].orgId]);
          await client.query(end);
          const probe = await client.query(
            `select nullif(current_setting('${schema}.org_id',true),'') as scope`,
          );
          expect(probe.rows[0].scope).toBeNull();
        } finally {
          await client.query('rollback').finally(() => client.release());
        }
      });
    }

    it(`${schema} enforces the workspace on reads and writes and clears it on reuse`, async () => {
      const [a, b] = orgs.map((org) => org.orgId);
      const client = await pool.connect();
      const insert = `insert into ${table} (${columns}) values (${values})`;
      const read = async () =>
        (await client.query(`select org_id from ${table} where org_id in ($1,$2)`, [a, b])).rows;
      try {
        await client.query('begin');
        await client.query(insert, [a]);
        await client.query(insert, [b]);
        const role = `${schema}_app`;
        if (schema === 'pm' || schema === 'crm') {
          const stage = readFileSync(
            new URL('../../../deploy/tenant-guards/stage.sql', import.meta.url),
            'utf8',
          );
          // Rehearse the actual deployment script, including a second run and rollback.
          await client.query(stage);
          await client.query(stage);
          // A later permissive policy must not widen the staged role's scope.
          await client.query(
            `create policy matrix_allow_all on ${table} for all to ${role} using (true) with check (true)`,
          );
          const report = async () =>
            (
              await client.query(
                readFileSync(new URL('../../../deploy/tenant-guards/preflight.sql', import.meta.url), 'utf8'),
              )
            ).rows.find((r) => r.app === schema);
          expect(await report()).toMatchObject({
            missing_staged_limit: '0',
            no_app_policy: '0',
            writable: '0',
          });
          await client.query(`grant usage on schema ${schema} to ${role}`);
          await client.query('savepoint narrow_grant');
          await client.query(`grant update(org_id) on ${table} to ${role}`);
          expect(await report()).toMatchObject({ column_only_writes: '1', writable: '0' });
          await client.query('rollback to narrow_grant');
          expect(await report()).toMatchObject({ column_only_writes: '0' });
          await client.query(`grant select,insert,update,delete on ${table} to ${role}`);
          expect(await report()).toMatchObject({ writable: '1' });
          await client.query('savepoint missing_policy');
          await client.query(`drop policy workspace_limit on ${table}`);
          expect(await report()).toMatchObject({ missing_staged_limit: '1' });
          await client.query('rollback to missing_policy');
          expect(await report()).toMatchObject({ missing_staged_limit: '0' });
        }
        await client.query(`set local role ${role}`);
        // Discover every table, including new migrations, under the actual restricted role.
        const inventory = await client.query(
          `
          select c.relname, row_security_active(c.oid) as active,
            exists (select from pg_policy p where p.polrelid=c.oid and p.polcmd='*'
              and p.polpermissive and (0=any(p.polroles) or current_user::regrole::oid=any(p.polroles))
              and p.polqual is not null and p.polwithcheck is not null) as covered
          from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname=$1 and c.relkind in ('r','p') and exists
            (select from pg_attribute where attrelid=c.oid and attname='org_id' and not attisdropped)
        `,
          [schema],
        );
        expect(inventory.rows.length).toBeGreaterThan(0);
        expect(inventory.rows.filter((row) => !row.active || !row.covered)).toEqual([]);
        expect(await read()).toEqual([]);
        await client.query('savepoint workspace');
        await client.query(`select set_config('${schema}.org_id',$1,true)`, [a]);
        expect(await read()).toEqual([{ org_id: a }]);
        expect((await client.query(`update ${table} set org_id=$1 where org_id=$1`, [b])).rowCount).toBe(0);
        expect((await client.query(`delete from ${table} where org_id=$1`, [b])).rowCount).toBe(0);
        // The policy must also stop moving an owned row into another workspace.
        await client.query('savepoint reassign');
        await expect(
          client.query(`update ${table} set org_id=$2 where org_id=$1`, [a, b]),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('rollback to reassign');
        expect(await read()).toEqual([{ org_id: a }]);
        await expect(client.query(insert, [b])).rejects.toMatchObject({ code: '42501' });
        await client.query('rollback to workspace');
        expect(await read()).toEqual([]);
        await client.query(`select set_config('${schema}.org_id',$1,true)`, [b]);
        expect(await read()).toEqual([{ org_id: b }]);
        expect((await client.query(`delete from ${table} where org_id=$1`, [b])).rowCount).toBe(1);
      } finally {
        await client.query('rollback').finally(() => client.release());
      }
    });
  }
});
