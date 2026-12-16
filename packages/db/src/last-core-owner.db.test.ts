import { expect, it } from 'vitest';
import { createTestOrg, databaseReady, pgCode } from './programs/test-support';

const ready = await databaseReady(['core.role_cutover', 'core.member_roles']);

for (const isolation of ['read committed', 'repeatable read'] as const) {
  it.skipIf(!ready)(
    `T-08 simultaneous independent owner departure and suspension preserve an active owner at ${isolation}`,
    async () => {
      const org = await createTestOrg('owner-race');
      const { orgId, userId, pool } = org;
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        const independent = await org.addUser('member');
        const dormant = await org.addUser('deactivated:owner');
        const restricted = await org.addUser('member');
        await pool.query("insert into core.role_cutover(org_id,app) values ($1,'core')", [orgId]);
        await pool.query(
          `insert into core.member_roles(org_id,user_id,app,template,scopes)
           values ($1,$2,'core','core.owner','{}'),($1,$3,'core','core.owner','{}'),
                  ($1,$4,'core','core.owner','{}'),($1,$5,'core','core.owner','{"site":[]}')`,
          [orgId, userId, independent, dormant, restricted],
        );
        for (const c of [first, second]) {
          await c.query('begin isolation level ' + isolation);
          await c.query("set local lock_timeout='20s'");
        }
        // Both decisions have already passed application checks. Occupy both
        // transactions before either can see the other's departure.
        await first.query('delete from core.member where organization_id=$1 and user_id=$2', [
          orgId,
          independent,
        ]);
        await second.query(
          "update core.member set role='deactivated:owner' where organization_id=$1 and user_id=$2",
          [orgId, userId],
        );
        const commits = await Promise.allSettled([first.query('commit'), second.query('commit')]);
        expect(commits.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const failed = commits.find((r) => r.status === 'rejected');
        expect(isolation === 'read committed' ? ['23514'] : ['23514', '40001']).toContain(
          pgCode(failed?.reason),
        );
        const active = await org.query<{ user_id: string }>(
          `select m.user_id from core.member m join core.member_roles r
           on m.organization_id=r.org_id and m.user_id=r.user_id
           where r.org_id=$1 and r.template='core.owner' and r.scopes='{}' and m.role not like 'deactivated:%'`,
          [orgId],
        );
        expect(active).toHaveLength(1);
        const survivor = [orgId, active[0]!.user_id];
        for (const statement of [
          'update core.member_roles set scopes=\'{"site":[]}\'',
          "update core.member_roles set template='core.admin'",
          'delete from core.member_roles',
        ]) {
          await expect(
            pool.query(statement + " where org_id=$1 and user_id=$2 and template='core.owner'", survivor),
          ).rejects.toMatchObject({ code: '23514', constraint: 'core_active_owner' });
        }
        // A transfer in one transaction is valid even if the old grant goes first.
        await org.tx(async (c) => {
          await c.query(
            "delete from core.member_roles where org_id=$1 and user_id=$2 and template='core.owner'",
            survivor,
          );
          await c.query(
            "update core.member_roles set scopes='{}' where org_id=$1 and user_id=$2 and template='core.owner'",
            [orgId, restricted],
          );
        });
      } finally {
        await Promise.all([first.query('rollback'), second.query('rollback')]);
        first.release();
        second.release();
        // The ordinary organization cascade must still work with live owners.
        await org.destroy();
      }
    },
    120000,
  );
}
