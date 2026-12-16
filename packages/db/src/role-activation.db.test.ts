import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

const ready = await databaseReady(['core.role_bootstrap']);
it.skipIf(!ready)(
  'provisions a new owner on activation, restricts marker visibility, and rejects risky defaults',
  async () => {
    const org = await createTestOrg('bootstrap');
    const c = await org.pool.connect();
    const id = randomUUID();
    try {
      await c.query('begin');
      await c.query(
        "insert into core.role_bootstrap(app) values ('core'),('projects'),('crm'),('crew'),('pulse'),('ledger'),('wms') on conflict do nothing",
      );
      await c.query(
        "insert into core.organization(id,name,slug,created_at) values($1,'bootstrap',$2,now())",
        [id, id],
      );
      expect((await c.query('select app from core.role_cutover where org_id=$1', [id])).rowCount).toBe(7);
      // Skip dependency on the app-local schema in Core-only CI.
      await c.query("delete from core.role_cutover where org_id=$1 and app in ('pulse','ledger','crew')", [
        id,
      ]);
      await c.query(
        "insert into core.member(id,organization_id,user_id,role,created_at) values($1,$2,$3,'owner',now())",
        [randomUUID(), id, org.userId],
      );
      expect(
        (
          await c.query('select template from core.member_roles where org_id=$1 order by template', [id])
        ).rows.map((r) => r.template),
      ).toEqual(['core.owner', 'crm.owner', 'projects.owner']);
      expect(
        (
          await c.query(
            "select core.inherited_templates('crew',array['member'],'supervisor') as crew,core.inherited_templates('pulse',array['member'],'manager') as pulse",
          )
        ).rows[0],
      ).toEqual({ crew: [], pulse: [] });
      for (const app of ['crew', 'pulse', 'ledger']) {
        const guard = app + '_app';
        if (
          !(
            await c.query(
              "select 1 from pg_roles where rolname=$1 and pg_has_role(current_user,oid,'member')",
              [guard],
            )
          ).rowCount
        )
          continue;
        await c.query('insert into core.role_cutover(org_id,app) values ($1,$2)', [id, app]);
        await c.query('set local role ' + guard);
        await c.query("select set_config($1,$2,true),set_config('kitstak.role_actor',$3,true)", [
          app + '.org_id',
          id,
          org.userId,
        ]);
        const check = async () =>
          (
            await c.query(
              "select core.role_enabled($1,$2) enabled,core.role_enabled($1,'core') other,core.role_editor_admin($1,$3) admin",
              [id, app, org.userId],
            )
          ).rows[0];
        expect(await check()).toEqual({ enabled: true, other: false, admin: true });
        await c.query('select set_config($1,$2,true)', [app + '.org_id', org.orgId]);
        expect(await check()).toEqual({ enabled: false, other: false, admin: false });
        await c.query('reset role');
      }
    } finally {
      await c.query('rollback');
      c.release();
      await org.destroy();
    }
  },
  120000,
);
