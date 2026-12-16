import { describe, it, expect } from 'vitest';
import { backfill } from '../scripts/role-backfill';
import { loadAssignments } from './member-roles';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from './programs/test-support';

const ready = await databaseReady([
  'core.roles',
  'core.member_roles',
  'core.role_permissions',
  'core.role_cutover',
]);

describe.skipIf(!ready)('PR-4 membership migration', () => {
  it('uses a frozen membership and undoes only its own unchanged assignments', async () => {
    const org = await createTestOrg('pr4');
    try {
      const userId = await org.addUser('viewer,member');
      const inactive = await org.addUser('deactivated:admin');
      const migrate = (mode: string, digest?: string) =>
        backfill(TEST_DATABASE_URL, org.orgId, 'core', mode, digest);
      const read = (id: string) => loadAssignments(org.db, { orgId: org.orgId, userId: id, app: 'core' });
      expect(await migrate('rehearse')).toMatchObject({ members: 3, assignments: 4 });
      expect(await read(userId)).toEqual([]);
      const marker = async () => org.query('select app from core.role_cutover where org_id=$1', [org.orgId]);
      expect(await marker()).toEqual([]);
      const result = await migrate('apply');
      expect(await marker()).toEqual([{ app: 'core' }]);
      if (!('receipt' in result) || !result.receipt) throw new Error('Missing apply receipt');
      expect((await read(userId)).map((a) => a.role).sort()).toEqual(['core.member', 'core.viewer']);
      expect(await read(inactive)).toEqual([]);
      await org.query("update core.member set role='admin' where organization_id=$1 and user_id=$2", [
        org.orgId,
        inactive,
      ]);
      expect((await read(inactive)).map((a) => a.role)).toEqual(['core.admin']);
      await org.query(
        "update core.member set role='deactivated:admin' where organization_id=$1 and user_id=$2",
        [org.orgId, inactive],
      );
      expect(await read(inactive)).toEqual([]);
      await expect(migrate('apply')).rejects.toThrow('Existing Core roles');
      expect(await migrate('apply', result.receipt)).toEqual(result);
      await expect(migrate('apply', 'wrong')).rejects.toThrow('Wrong receipt');
      await expect(migrate('undo', 'wrong')).rejects.toThrow('Wrong receipt');
      expect(await read(userId)).toHaveLength(2);
      await migrate('undo', result.receipt);
      expect(await marker()).toEqual([]);
      expect(await read(userId)).toEqual([]);
      expect(await read(org.userId)).toEqual([]);
      await org.addUser('unrecognized');
      await expect(migrate('apply')).rejects.toThrow('Unrecognized membership');
      expect(await read(userId)).toEqual([]);
    } finally {
      await org.destroy();
    }
  }, 90_000);
});
