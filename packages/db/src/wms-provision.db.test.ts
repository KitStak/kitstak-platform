import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';
import { loadAssignments } from './member-roles';
import { provisionFirstWarehouseAdmin, provisionWarehouseProfile } from './wms-provision';
import { PERMISSION_KEYS } from './wms-permission-catalog';

const ready = await databaseReady(['core.role_cutover', 'core.member_roles']);
it.skipIf(!ready)(
  'creates a first warehouse admin and scoped roles only for new profiles',
  async () => {
    const org = await createTestOrg('wmsprovision');
    const { orgId, userId, db } = org;
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
      vi.stubEnv('NODE_ENV', 'production');
      const start = () => db.transaction((tx) => provisionFirstWarehouseAdmin(tx, { orgId, userId }));
      await expect(start()).rejects.toThrow('not been activated');
      await org.query("insert into core.role_cutover(org_id,app) values($1,'wms')", [orgId]);
      await start();
      await expect(start()).rejects.toThrow('already has warehouse roles');
      const read = (id: string) => loadAssignments(db, { orgId, userId: id, app: 'wms' });
      expect(await read(userId)).toMatchObject([
        { role: 'wms.admin', scopes: { warehouse: 'all', client: 'all' } },
      ]);
      const member = await org.addUser('member');
      const session = async (actorId: string) =>
        (
          await org.query<{ id: string }>(
            `
        insert into core.session(token,user_id,expires_at,created_at,updated_at,active_organization_id)
        values(gen_random_uuid()::text,$1,now()+interval '1 day',now(),now(),$2) returning id`,
            [actorId, orgId],
          )
        )[0]!.id;
      const input = {
        orgId,
        userId: member,
        actorId: userId,
        sessionId: await session(userId),
        legacyRole: 'viewer',
        hasProfile: true,
        roleCount: 1,
        granted: [PERMISSION_KEYS.find((key) => key.endsWith('.view'))!],
        warehouseIds: ['west'],
        clients: ['retail'],
        restrictions: ['carrier_cost'],
      };
      await expect(
        db.transaction((tx) => provisionWarehouseProfile(tx, { ...input, sessionId: 'none' })),
      ).rejects.toThrow('active member');
      await db.transaction((tx) => provisionWarehouseProfile(tx, input));
      expect(await read(member)).toMatchObject([
        { denies: ['wms.carrier_cost'], scopes: { warehouse: ['west'], client: ['retail'] } },
      ]);
      const blocked = await org.addUser('member');
      const memberSession = await session(member);
      await expect(
        db.transaction((tx) =>
          provisionWarehouseProfile(tx, {
            ...input,
            sessionId: memberSession,
            actorId: member,
            userId: blocked,
            clients: 'all',
          }),
        ),
      ).rejects.toThrow();
      expect(await read(blocked)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  120000,
);
