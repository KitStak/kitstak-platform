import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable } from './db-fixture';

it.skipIf(process.env.REQUIRE_DB !== '1' && !(await databaseAvailable()))(
  'CRM member edits require current Core and inherited CRM grants',
  async () => {
    const { updateMemberRole, listMembers } = await import('../members');
    const { ForbiddenError } = await import('@/server/http/errors');
    const fixture = await createTestOrgs([
      { key: 'delegation', users: { owner: 'owner', target: 'viewer' } },
    ]);
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
      const org = fixture.orgs.delegation!;
      const ctx = { ...(await ctxFor(org, 'owner')), signedInAt: new Date() };
      const member = (await listMembers(ctx)).find((m) => m.userId === org.users.target!.id)!;
      await ctx.db.execute(sql`insert into core.role_cutover(org_id,app)
      values(${org.orgId},'core'),(${org.orgId},'crm') on conflict do nothing`);
      const allow = (app: string) =>
        ctx.db.execute(sql`insert into core.member_roles(org_id,user_id,app,template)
      values(${org.orgId},${ctx.userId},${app},${app + '.owner'}) on conflict do nothing`);
      await expect(updateMemberRole(ctx, member.memberId, 'admin')).rejects.toBeInstanceOf(ForbiddenError);
      await allow('core');
      await expect(updateMemberRole(ctx, member.memberId, 'admin')).rejects.toBeInstanceOf(ForbiddenError);
      await allow('crm');
      await expect(
        updateMemberRole({ ...ctx, signedInAt: null }, member.memberId, 'admin'),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect((await updateMemberRole(ctx, member.memberId, 'admin')).role).toBe('admin');
    } finally {
      vi.unstubAllEnvs();
      await fixture.cleanup();
    }
  },
);

it('preserves an item-only grant through service and transaction contexts', async () => {
  const { serviceContext, withExecutor } = await import('../context');
  const { allowedPaletteGroups } = await import('../shell-search-model');
  const { contextHasPermission } = await import('@/server/rbac/permissions');
  const ctx = serviceContext({
    user: { id: 'actor' },
    org: {
      organization: { id: 'org', name: 'Org', slug: 'org', logo: null },
      memberId: 'member',
      roles: ['guest'],
      role: 'guest',
      roleString: 'owner',
      permissions: ['item:read'],
      network: { enabled: false, rules: [] },
      assignments: [{ app: 'crm', role: 'custom:item-only', permissions: ['crm.items.read'] }],
    },
  });
  const tx = withExecutor(ctx, ctx.db);
  expect([...allowedPaletteGroups(tx)]).toEqual(['items']);
  expect(contextHasPermission(tx, 'board:read')).toBe(false);
  expect(contextHasPermission(tx, 'item:write')).toBe(false);
});

it.skipIf(process.env.REQUIRE_DB !== '1' && !(await databaseAvailable()))(
  'T-08 protects suspended billing, sensitive templates and retained owner grants',
  async () => {
    const { updateMemberRole, removeMember, listMembers } = await import('../members');
    const { setMemberActive } = await import('../admin-users');
    const { ForbiddenError } = await import('@/server/http/errors');
    const fixture = await createTestOrgs([
      { key: 'restore', users: { owner: 'owner', admin: 'admin', target: 'member' } },
    ]);
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
      const org = fixture.orgs.restore!;
      const owner = { ...(await ctxFor(org, 'owner')), signedInAt: new Date() };
      const admin = { ...(await ctxFor(org, 'admin')), signedInAt: new Date() };
      const target = org.users.target!.id;
      const id = (await listMembers(owner)).find((m) => m.userId === target)!.memberId;
      const db = owner.db;
      await db.execute(
        sql`insert into core.role_cutover(org_id,app) values(${org.orgId},'core'),(${org.orgId},'crm')`,
      );
      const grant = (userId: string, app: string, role: string) =>
        db.execute(
          sql`insert into core.member_roles(org_id,user_id,app,template) values (${org.orgId},${userId},${app},${app + '.' + role}) on conflict do nothing`,
        );
      await grant(owner.userId, 'core', 'owner');
      await grant(admin.userId, 'core', 'admin');
      await grant(target, 'core', 'member');
      await db.execute(sql`insert into core.billing_managers(org_id,user_id) values(${org.orgId},${target})`);
      await expect(setMemberActive(admin, id, false)).rejects.toBeInstanceOf(ForbiddenError);
      await setMemberActive(owner, id, false);
      // 0008 revokes the separate manager row on suspension. A retained
      // canonical assignment is still privileged even after that cleanup.
      const revoked = await db.execute(
        sql`select 1 from core.billing_managers where org_id=${org.orgId} and user_id=${target}`,
      );
      expect(revoked.rows).toHaveLength(0);
      await grant(target, 'core', 'billing');
      await expect(updateMemberRole(owner, id, 'viewer')).rejects.toBeInstanceOf(ForbiddenError);
      await expect(setMemberActive(admin, id, true), 'no billing delegation').rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await setMemberActive(owner, id, true);
      await db.execute(
        sql`delete from core.member_roles where org_id=${org.orgId} and user_id=${target} and template='core.billing'`,
      );
      await grant(target, 'crm', 'admin');
      await setMemberActive(owner, id, false);
      await expect(setMemberActive(owner, id, true), 'no CRM permissions').rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await grant(owner.userId, 'crm', 'owner');
      await expect(
        setMemberActive({ ...owner, signedInAt: null }, id, true),
        'no freshness',
      ).rejects.toBeInstanceOf(ForbiddenError);
      await setMemberActive(owner, id, true);
      await grant(target, 'core', 'owner');
      await expect(setMemberActive(admin, id, false)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(removeMember(admin, id)).rejects.toBeInstanceOf(ForbiddenError);
      await db.execute(
        sql`delete from core.member_roles where org_id=${org.orgId} and user_id=${owner.userId} and template='core.owner'`,
      );
      await expect(removeMember(await ctxFor(org, 'target'), id)).rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      vi.unstubAllEnvs();
      await fixture.cleanup();
    }
  },
  120000,
);
