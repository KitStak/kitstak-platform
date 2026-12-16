import type { PoolClient } from 'pg';
import { expect, it } from 'vitest';
import { createTestOrg, databaseReady, pgCode } from './programs/test-support';

const ready = await databaseReady(['core.role_cutover', 'core.member_roles']);
const leave = 'delete from core.member where organization_id=$1 and user_id=$2';
const suspend = "update core.member set role='DeAcTiVaTeD:owner' where organization_id=$1 and user_id=$2";
const lastOwner = { code: '23514', constraint: 'active_product_owner' };

for (const isolation of ['read committed', 'repeatable read'] as const) {
  it.skipIf(!ready)(
    `T-08 simultaneous product owner exit and suspension retain one active owner at ${isolation}`,
    async () => {
      const org = await createTestOrg('product-owner-race');
      const { orgId, userId, pool } = org;
      const a = await pool.connect();
      const b = await pool.connect();
      try {
        const second = await org.addUser('member');
        const dormant = await org.addUser('admin, Deactivated:owner');
        const scoped = await org.addUser('member');
        await org.query("insert into core.role_cutover(org_id,app) values ($1,'projects')", [orgId]);
        await org.query(
          `insert into core.member_roles(org_id,user_id,app,template,scopes) values
          ($1,$2,'projects','projects.owner','{"project":"all"}'),
          ($1,$3,'projects','projects.owner','{"project":"all"}'),
          ($1,$4,'projects','projects.owner','{"project":"all"}'),
          ($1,$5,'projects','projects.owner','{"project":["one"]}')`,
          [orgId, userId, second, dormant, scoped],
        );
        // Both callers observed a replacement before either write.
        for (const c of [a, b]) {
          await c.query('begin isolation level ' + isolation);
          await c.query("set local lock_timeout='20s'");
          const rows = await c.query(
            'select user_id from core.member where organization_id=$1 and user_id in ($2,$3)',
            [orgId, userId, second],
          );
          expect(rows.rowCount).toBe(2);
        }
        const depart = async (c: PoolClient, query: string, id: string) => {
          await c.query(query, [orgId, id]);
          await c.query('commit');
        };
        const outcomes = await Promise.allSettled([depart(a, leave, second), depart(b, suspend, userId)]);
        expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const failed = outcomes.find((r) => r.status === 'rejected');
        expect(isolation === 'read committed' ? ['23514'] : ['23514', '40001']).toContain(
          pgCode(failed?.reason),
        );
        await Promise.all([a.query('rollback'), b.query('rollback')]);
        const active = await org.query<{ user_id: string }>(
          `select mr.user_id from core.member_roles mr
          join core.member m on m.organization_id=mr.org_id and m.user_id=mr.user_id
          where mr.org_id=$1 and mr.template='projects.owner'
          and m.role !~* '(^|,)[[:space:]]*deactivated:' and mr.scopes='{"project":"all"}'`,
          [orgId],
        );
        expect(active).toHaveLength(1);
        for (const action of [leave, suspend])
          await expect(org.query(action, [orgId, active[0]!.user_id])).rejects.toMatchObject(lastOwner);
      } finally {
        await Promise.all([a.query('rollback'), b.query('rollback')]);
        a.release();
        b.release();
        await org.destroy();
      }
    },
    120000,
  );
}

it.skipIf(!ready)(
  'T-08 only an active unrestricted owner in the same cut-over product can take over',
  async () => {
    const org = await createTestOrg('product-owner-scope');
    const { orgId, userId } = org;
    try {
      const other = await org.addUser('member');
      await org.query(
        `insert into core.member_roles(org_id,user_id,app,template,scopes)
      values ($1,$2,'crm','crm.owner','{}'),($1,$3,'projects','projects.owner','{"project":"all"}')`,
        [orgId, userId, other],
      );
      for (const product of ['crm', 'crew', 'ledger', 'pulse', 'projects']) {
        await org.query('insert into core.role_cutover(org_id,app) values ($1,$2)', [orgId, product]);
        if (product !== 'crm')
          await org.query(
            `insert into core.member_roles(org_id,user_id,app,template,scopes)
        values ($1,$2,$3,$3||'.owner',$4::jsonb)`,
            [
              orgId,
              userId,
              product,
              product === 'crew' ? { site: 'all' } : product === 'projects' ? { project: 'all' } : {},
            ],
          );
        if (product !== 'projects') {
          await expect(org.query(leave, [orgId, userId])).rejects.toMatchObject(lastOwner);
          await org.query('delete from core.role_cutover where org_id=$1 and app=$2', [orgId, product]);
        }
      }
      // The second Projects owner can take over once the other cutovers are undone.
      await org.query(leave, [orgId, userId]);
      await expect(org.query(leave, [orgId, other])).rejects.toMatchObject(lastOwner);
      await org.query("delete from core.role_cutover where org_id=$1 and app='projects'", [orgId]);
      await org.query(leave, [orgId, other]);
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 ownerless setup allows scoped, suspended and ordinary departures with temporary tables',
  async () => {
    const org = await createTestOrg('ownerless');
    const { orgId, userId } = org;
    try {
      const dormant = await org.addUser('Deactivated:owner');
      const ordinary = await org.addUser('member');
      await org.query("insert into core.role_cutover(org_id,app) values ($1,'projects')", [orgId]);
      await org.query(
        `insert into core.member_roles(org_id,user_id,app,template,scopes) values
       ($1,$2,'projects','projects.owner','{"project":[]}'),($1,$3,'projects','projects.owner','{"project":"all"}')`,
        [orgId, userId, dormant],
      );
      await org.tx(async (c) => {
        await c.query('create temp table member_roles(unrelated integer) on commit drop');
        await c.query('create temp table role_cutover(unrelated integer) on commit drop');
        for (const id of [ordinary, dormant, userId]) await c.query(leave, [orgId, id]);
      });
      expect(await org.query('select user_id from core.member where organization_id=$1', [orgId])).toEqual(
        [],
      );
    } finally {
      await org.destroy();
    }
  },
);

for (const [product, dimension] of [
  ['crew', 'site'],
  ['projects', 'project'],
] as const) {
  it.skipIf(!ready)(
    `T-08 ${product} needs explicit ${dimension}=all to protect an owner or replace one`,
    async () => {
      const org = await createTestOrg('required-owner-scope');
      const { orgId, userId } = org;
      try {
        const missing = await org.addUser('member');
        await org.query('insert into core.role_cutover(org_id,app) values ($1,$2)', [orgId, product]);
        await org.query(
          `insert into core.member_roles(org_id,user_id,app,template,scopes)
         values ($1,$2,$4,$4||'.owner',$5::jsonb),($1,$3,$4,$4||'.owner','{}')`,
          [orgId, userId, missing, product, { [dimension]: 'all' }],
        );
        await expect(org.query(leave, [orgId, userId])).rejects.toMatchObject(lastOwner);
        // Removing the good grant directly is governed by the product role editor.
        await org.query('delete from core.member_roles where org_id=$1 and user_id=$2', [orgId, userId]);
        await org.query(leave, [orgId, missing]);
      } finally {
        await org.destroy();
      }
    },
  );
}
