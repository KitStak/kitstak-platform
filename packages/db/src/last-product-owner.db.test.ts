import type { PoolClient } from 'pg';
import { wmsSchemaNameForOrg } from './wms-tenants';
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
        // A scoped peer cannot replace an active global owner through direct edits either.
        await expect(
          org.query('delete from core.member_roles where org_id=$1 and user_id=$2', [orgId, userId]),
        ).rejects.toMatchObject(lastOwner);
        await expect(
          org.query("update core.member_roles set scopes='{}' where org_id=$1 and user_id=$2", [
            orgId,
            userId,
          ]),
        ).rejects.toMatchObject(lastOwner);
        await org.query('delete from core.role_cutover where org_id=$1 and app=$2', [orgId, product]);
        await org.query('delete from core.member_roles where org_id=$1 and user_id=$2', [orgId, userId]);
        await org.query(leave, [orgId, missing]);
      } finally {
        await org.destroy();
      }
    },
  );
}

const globalAdmin = { warehouse: 'all', client: 'all' };
const adminGrant =
  "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'wms','wms.admin',$3)";
const adminWhere = " where org_id=$1 and user_id=$2 and template='wms.admin'";
const revokeAdmin = 'delete from core.member_roles' + adminWhere;
const narrowAdmin = 'update core.member_roles set scopes=$3' + adminWhere;

it.skipIf(!ready)(
  'T-08 protects the last WMS admin against membership and direct grant losses until undo',
  async () => {
    const org = await createTestOrg('admin-loss');
    const { userId, orgId } = org;
    try {
      const peer = await org.addUser('member');
      const suspended = await org.addUser('member,DeActivated:owner');
      await org.query("insert into core.role_cutover(org_id,app) values ($1,'wms')", [orgId]);
      await org.query(adminGrant, [orgId, userId, globalAdmin]);
      await org.query(adminGrant, [orgId, suspended, globalAdmin]);
      await org.query(adminGrant, [orgId, peer, {}]);
      for (const restricted of [
        {},
        { warehouse: 'all' },
        { client: 'all' },
        { ...globalAdmin, warehouse: ['A'] },
        { ...globalAdmin, client: ['A'] },
        { ...globalAdmin, site: [] },
      ]) {
        await org.query(narrowAdmin, [orgId, peer, restricted]);
        await expect(org.query(leave, [orgId, userId])).rejects.toMatchObject(lastOwner);
      }
      for (const statement of [
        suspend,
        revokeAdmin,
        "update core.member_roles set template='wms.viewer'" + adminWhere,
      ]) {
        await expect(org.query(statement, [orgId, userId])).rejects.toMatchObject(lastOwner);
      }
      await expect(org.query(narrowAdmin, [orgId, userId, { warehouse: 'all' }])).rejects.toMatchObject(
        lastOwner,
      );
      // Grants may transfer within one transaction, including a revoke-first transfer.
      await org.tx(async (c) => {
        await c.query(revokeAdmin, [orgId, userId]);
        await c.query(narrowAdmin, [orgId, peer, globalAdmin]);
      });
      await org.query(leave, [orgId, userId]);
      await expect(org.query(leave, [orgId, peer])).rejects.toMatchObject(lastOwner);
      await org.tx(async (c) => {
        await c.query(revokeAdmin, [orgId, peer]);
        await c.query("delete from core.role_cutover where org_id=$1 and app='wms'", [orgId]);
      });
      await org.query(leave, [orgId, peer]);
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)('T-08 a provisioned WMS admin replacement needs an active warehouse profile', async () => {
  const org = await createTestOrg('admin-warehouse');
  const { orgId, userId } = org;
  const schema = wmsSchemaNameForOrg(orgId);
  try {
    const peer = await org.addUser('member');
    await org.query(`create schema ${schema};
      create table ${schema}.user_profiles(user_id uuid primary key);
      create table ${schema}.users(id text primary key,is_active boolean)`);
    await org.query("insert into core.wms_tenants(org_id,schema_name,status) values ($1,$2,'active')", [
      orgId,
      schema,
    ]);
    await org.query("insert into core.role_cutover(org_id,app) values ($1,'wms')", [orgId]);
    for (const id of [userId, peer]) await org.query(adminGrant, [orgId, id, globalAdmin]);
    await org.query(`insert into ${schema}.user_profiles values ($1)`, [userId]);
    await expect(org.query(leave, [orgId, userId])).rejects.toMatchObject(lastOwner);
    await org.query(`insert into ${schema}.user_profiles values ($1)`, [peer]);
    await org.query(`insert into ${schema}.users values ($1,false)`, [peer]);
    await expect(org.query(suspend, [orgId, userId])).rejects.toMatchObject(lastOwner);
    await expect(org.query(revokeAdmin, [orgId, userId])).rejects.toMatchObject(lastOwner);
    // A profile without a legacy user row can open the tenant.
    await org.query(`delete from ${schema}.users where id=$1`, [peer]);
    await org.query(leave, [orgId, userId]);
    await expect(org.query(revokeAdmin, [orgId, peer])).rejects.toMatchObject(lastOwner);
  } finally {
    await org.query(`drop schema if exists ${schema} cascade`);
    await org.destroy();
  }
});

for (const [app, template, scope] of [
  ['wms', 'wms.admin', globalAdmin],
  ['crm', 'crm.owner', {}],
  ['projects', 'projects.owner', { project: 'all' }],
  ['crew', 'crew.owner', { site: 'all' }],
  ['ledger', 'ledger.owner', {}],
  ['pulse', 'pulse.owner', {}],
] as const) {
  for (const transition of ['departure', 'suspension', 'reactivation and departure'] as const) {
    for (const isolation of ['read committed', 'repeatable read'] as const) {
      it.skipIf(!ready)(
        `T-08 ${app} ${transition} vs grant revocation preserves one active owner at ${isolation}`,
        async () => {
          const org = await createTestOrg('grant-owner-race');
          const { orgId, userId, pool } = org;
          const a = await pool.connect();
          const b = await pool.connect();
          try {
            const reactivate = transition === 'reactivation and departure';
            const peer = await org.addUser(reactivate ? 'deactivated:member' : 'member');
            await org.query('insert into core.role_cutover(org_id,app) values ($1,$2)', [orgId, app]);
            for (const id of [userId, peer])
              await org.query(
                'insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,$3,$4,$5)',
                [orgId, id, app, template, scope],
              );
            for (const c of [a, b]) {
              await c.query('begin isolation level ' + isolation);
              await c.query("set local lock_timeout='20s'");
            }
            // replaceAppTemplate deletes a grant before adding its replacement.
            // Until commit, each transaction sees the other owner's old grant.
            await a.query('delete from core.member_roles where org_id=$1 and user_id=$2 and template=$3', [
              orgId,
              reactivate ? peer : userId,
              template,
            ]);
            if (reactivate) {
              await b.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
                orgId,
                peer,
              ]);
              await b.query(leave, [orgId, userId]);
            } else {
              await b.query(transition === 'departure' ? leave : suspend, [orgId, peer]);
            }
            const outcomes = await Promise.allSettled([a.query('commit'), b.query('commit')]);
            expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            const failure = outcomes.find((r) => r.status === 'rejected');
            expect(isolation === 'read committed' ? ['23514'] : ['23514', '40001']).toContain(
              pgCode(failure?.reason),
            );
            const active = await org.query(
              `select mr.user_id from core.member_roles mr
        join core.member m on m.organization_id=mr.org_id and m.user_id=mr.user_id
        where mr.org_id=$1 and mr.template=$2 and m.role !~* 'deactivated:'`,
              [orgId, template],
            );
            expect(active).toHaveLength(1);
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
  }
}

it.skipIf(!ready)(
  'T-08 product owner handoff allows revoke-first, blocks loss before suspension and permits PR-4 undo',
  async () => {
    const org = await createTestOrg('owner-handoff');
    const { orgId, userId } = org;
    const add =
      "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'crm','crm.owner','{}')";
    const remove = "delete from core.member_roles where org_id=$1 and user_id=$2 and template='crm.owner'";
    try {
      const peer = await org.addUser('member');
      await org.query("insert into core.role_cutover(org_id,app) values ($1,'crm')", [orgId]);
      await org.query(add, [orgId, userId]);
      await expect(
        org.tx(async (c) => {
          await c.query(remove, [orgId, userId]);
          await c.query(suspend, [orgId, userId]);
        }),
      ).rejects.toMatchObject(lastOwner);
      await org.tx(async (c) => {
        await c.query(remove, [orgId, userId]);
        await c.query(add, [orgId, peer]);
      });
      await expect(
        org.query("update core.member_roles set template='crm.viewer' where org_id=$1 and user_id=$2", [
          orgId,
          peer,
        ]),
      ).rejects.toMatchObject(lastOwner);
      await org.tx(async (c) => {
        await c.query(remove, [orgId, peer]);
        await c.query("delete from core.role_cutover where org_id=$1 and app='crm'", [orgId]);
      });
    } finally {
      await org.destroy();
    }
  },
);
