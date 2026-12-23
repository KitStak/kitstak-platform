import { afterAll, expect, it, vi } from 'vitest';
import { addPerson, createTestOrg, openTestDb, removeTestOrg, testRuntime } from '../testing/db';
import { addBillingManager, getBillingAccess, listBillingHolders, removeBillingManager } from './access';
import { billingRecipients } from './outbox';

const { pool, db, available } = await openTestDb();
afterAll(async () => {
  await pool.end();
});

it.skipIf(!available)(
  'keeps grants and billing recipients aligned across the membership lifecycle',
  async () => {
    const org = await createTestOrg(pool);
    const { orgId, owner } = org;
    const users: string[] = [];
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm,projects');
      vi.stubEnv('NODE_ENV', 'production');
      const rt = testRuntime(db);
      const actor = { userId: owner.id, label: owner.name };
      const ownerInput = { orgId, userId: owner.id, role: 'owner' };
      expect((await getBillingAccess(db, ownerInput)).canManage).toBe(false);
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,template) values($1,$2,'core','core.owner')",
        [orgId, owner.id],
      );
      expect((await getBillingAccess(db, ownerInput)).canManage).toBe(false);
      expect(await listBillingHolders(db, orgId)).toEqual([]);
      await pool.query(
        "insert into core.role_cutover(org_id,app) values($1,'core'),($1,'crm'),($1,'projects')",
        [orgId],
      );
      expect((await getBillingAccess(db, ownerInput)).canManage).toBe(true);
      const person = await addPerson(pool, orgId, 'member');
      users.push(person.id);
      const input = { orgId, userId: person.id, actor };
      const args = [orgId, person.id];
      const templates = async () =>
        (
          await pool.query(
            'select template from core.member_roles where org_id=$1 and user_id=$2 order by template',
            args,
          )
        ).rows.map((r) => r.template);
      const access = async () => getBillingAccess(db, { ...input, role: 'member' });
      const change = async (role: string) =>
        pool.query('update core.member set role=$3 where organization_id=$1 and user_id=$2', [...args, role]);
      expect(await templates()).toEqual(['core.member', 'crm.member', 'projects.member']);
      expect((await addBillingManager(rt, { ...input, actor: { ...actor, userId: person.id } })).ok).toBe(
        false,
      );
      // The common rule for sensitive permissions (AZ-22): `core.billing` is granted only after a recent sign in.
      const signIn = { code: 'forbidden', message: expect.stringContaining('sign in again') };
      const stale = new Date(Date.now() - 16 * 60_000);
      expect(await addBillingManager(rt, input)).toMatchObject({ ok: false, error: signIn });
      expect(await addBillingManager(rt, { ...input, signedInAt: stale })).toMatchObject({
        ok: false,
        error: signIn,
      });
      expect((await access()).canManage).toBe(false);
      expect(await templates()).toEqual(['core.member', 'crm.member', 'projects.member']);
      expect((await addBillingManager(rt, { ...input, signedInAt: new Date() })).ok).toBe(true);
      expect((await access()).canManage).toBe(true);
      expect(await billingRecipients(db, orgId)).toContain(person.email);
      expect((await removeBillingManager(rt, input)).ok).toBe(true);
      expect((await access()).canManage).toBe(false);
      expect(await billingRecipients(db, orgId)).not.toContain(person.email);
      const actions = await pool.query(
        "select action from core.role_change_log where org_id=$1 and user_id=$2 and actor_id=$3 and template='core.billing' order by occurred_at",
        [...args, owner.id],
      );
      expect(actions.rows.map((a) => a.action)).toEqual(['member_roles.insert', 'member_roles.delete']);
      await change('admin,billing');
      expect(await templates()).toEqual(['core.admin', 'core.billing', 'crm.admin', 'projects.admin']);
      expect((await access()).canManage).toBe(true);
      await pool.query(
        "delete from core.member_roles where org_id=$1 and user_id=$2 and template='core.billing'",
        args,
      );
      await change('billing,admin');
      expect((await access()).canManage).toBe(false);
      expect((await listBillingHolders(db, orgId)).map((r) => r.userId)).toEqual([owner.id]);
      await change('deactivated:admin,billing');
      expect((await access()).canView).toBe(false);
      await change('member');
      expect(await templates()).toEqual(['core.member', 'crm.member', 'projects.member']);
      await change('billing');
      expect((await removeBillingManager(rt, input)).ok).toBe(true);
      expect(await templates()).toEqual([]);
      expect((await access()).canView).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      await removeTestOrg(pool, org, users);
    }
  },
  120000,
);
