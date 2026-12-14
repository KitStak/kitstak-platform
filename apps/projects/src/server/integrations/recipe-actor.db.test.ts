import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { recipeActor } from './recipe-actor';
it.skipIf(!(await databaseReady(['core.member', 'pm.record_triggers'])))(
  'reloads creator rights on each sweep and ignores the owner running it',
  async () => {
    const org = await createTestOrg('recipe-check');
    try {
      const caller = await org.member('owner'),
        creator = await org.member('member');
      const check = () =>
        recipeActor(caller, { orgId: org.orgId, createdBy: creator.userId, kind: 'crm_deal_won' });
      expect(await check()).toMatchObject({ orgRole: 'member', userId: creator.userId });
      for (const role of ['viewer', 'deactivated:owner', 'member,deactivated:admin']) {
        await org.query('update core.member set role=$3 where organization_id=$1 and user_id=$2', [
          org.orgId,
          creator.userId,
          role,
        ]);
        expect(await check()).toBeNull();
      }
    } finally {
      await org.destroy();
    }
  },
);
