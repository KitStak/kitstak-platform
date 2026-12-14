/** T-06. Exercise real app roles against the migrated CI database. No customer fixtures. */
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
        // Rehearse the next two roles only in this rolled-back test transaction.
        // Never grant access to a table without a direct tenant key.
        const staged = schema === 'crm' || schema === 'pm';
        const role = staged ? `matrix_${schema}_${process.pid}` : `${schema}_app`;
        if (staged) {
          await client.query(`create role ${role} nologin nosuperuser nobypassrls`);
          await client.query(`grant usage on schema ${schema} to ${role}`);
          const tables = await client.query<{ name: string }>(
            `
            select format('%I.%I',n.nspname,c.relname) as name
            from pg_class c join pg_namespace n on n.oid=c.relnamespace
            join pg_attribute a on a.attrelid=c.oid
            where n.nspname=$1 and c.relkind in ('r','p') and a.attname='org_id' and not a.attisdropped`,
            [schema],
          );
          for (const { name } of tables.rows) {
            const predicate = `org_id=nullif(current_setting('${schema}.org_id',true),'')::uuid`;
            await client.query(
              `create policy ${role} on ${name} to ${role} using (${predicate}) with check (${predicate})`,
            );
          }
          await client.query(`grant select,insert,update,delete on ${table} to ${role}`);
        }
        await client.query(`set local role ${role}`);
        // Discover every table, including new migrations, under the actual restricted role.
        const inventory = await client.query(
          `
          select c.relname, row_security_active(c.oid) as active,
            exists (select from pg_policy p where p.polrelid=c.oid and p.polcmd='*'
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
