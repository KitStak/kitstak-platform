import type { Session } from '@/server/auth/session';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable } from './db-fixture';

it.skipIf(process.env.REQUIRE_DB !== '1' && !(await databaseAvailable()))(
  'T-08 a Core owner with no CRM assignment retains membership and billing without CRM access',
  async () => {
    const session = await import('@/server/auth/session');
    const fixture = await createTestOrgs([{ key: 'coreonly', users: { owner: 'owner', backup: 'owner' } }]);
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      const org = fixture.orgs.coreonly!;
      const { db, userId, orgId } = await ctxFor(org, 'owner');
      await db.execute(
        sql`insert into core.role_cutover(org_id,app) values (${orgId},'core'),(${orgId},'crm')`,
      );
      await db.execute(
        sql`insert into core.member_roles(org_id,user_id,app,template) values (${orgId},${userId},'core','core.owner')`,
      );
      const identity = { user: { id: userId }, session: { id: crypto.randomUUID() } } as Session;
      vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue(identity);
      const { withApi } = await import('@/server/api');
      const { POST } = await import('@/app/api/v1/assets/route');
      const { GET: home } = await import('@/app/api/v1/shell/home/route');
      const { GET: boards } = await import('@/app/api/v1/boards/route');
      const billing = withApi({ permission: 'org:billing', rateLimit: false }, (ctx) => ({
        role: ctx.org.roleString,
        roles: ctx.org.roles,
      }));
      const req = (method = 'GET') =>
        new Request('http://localhost:3100/api/v1/assets', {
          method,
          headers: { 'x-org-id': orgId, origin: 'http://localhost:3100' },
        });
      const context = { params: Promise.resolve({}) };
      // Reach the real membership-only upload handler. No file is supplied or stored.
      expect((await POST(req('POST'), context)).status).toBe(400);
      const response = await billing(req(), context);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { role: 'owner', roles: [] } });
      expect((await home(req(), context)).status).toBe(404);
      expect((await boards(req(), context)).status).toBe(404);
      expect(await session.findOrgMembership(userId, orgId)).toBeNull();
      await db.execute(
        sql`insert into core.member_roles(org_id,user_id,app,template) values (${orgId},${org.users.backup!.id},'core','core.owner')`,
      );
      await db.execute(sql`delete from core.member_roles where org_id=${orgId} and user_id=${userId}`);
      expect((await billing(req(), context)).status).toBe(404);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await fixture.cleanup();
    }
  },
  180000,
);
