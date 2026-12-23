/**
 * The common rule for sensitive permissions in Pulse (AZ-22, PERMISSION_REGISTRY.md section 5.7): a new default
 * member role holds no sensitive permission. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { clearMemberRole, setMemberRole } from './roles';
import { getSettings, updateSettings } from './settings';

const ready = await databaseReady();

describe.skipIf(!ready)('Pulse and the common rule for sensitive permissions', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('pulse-sensitive-rule');
    owner = await org.member('owner', 'Rule Owner');
    await getSettings(owner);
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('refuses a new default role that holds sensitive permissions, even from the owner', async () => {
    await expect(updateSettings(owner, { defaultMemberRole: 'manager' })).rejects.toMatchObject({
      code: 'VALIDATION',
      fields: { defaultMemberRole: expect.stringContaining('sensitive') },
    });
    expect((await getSettings(owner)).defaultMemberRole).toBe('none');
  });

  it('accepts the default roles that hold nothing sensitive', async () => {
    for (const role of ['supervisor', 'viewer', 'none'] as const)
      expect((await updateSettings(owner, { defaultMemberRole: role })).defaultMemberRole).toBe(role);
  });

  it('keeps a manager default saved before the rule, so other settings still save', async () => {
    await org.query("update pulse.settings set default_member_role = 'manager' where org_id = $1", [
      org.orgId,
    ]);
    const saved = await updateSettings(owner, { defaultMemberRole: 'manager', jobNumberPrefix: 'KS' });
    expect(saved).toMatchObject({ defaultMemberRole: 'manager', jobNumberPrefix: 'KS' });
    // Once changed away, it cannot come back.
    await updateSettings(owner, { defaultMemberRole: 'none' });
    await expect(updateSettings(owner, { defaultMemberRole: 'manager' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('never lets an integration or a job set the default role', async () => {
    await expect(
      updateSettings({ ...owner, actorKind: 'integration' }, { defaultMemberRole: 'viewer' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('never lets an automation, an integration or a job give or take a role', async () => {
    const member = await org.member('member', 'Rule Member');
    await setMemberRole(owner, member.userId, { role: 'viewer' });
    const role = async () =>
      (
        await org.query<{ role: string }>(
          'select role from pulse.member_roles where org_id = $1 and user_id = $2',
          [org.orgId, member.userId],
        )
      )[0]?.role;
    for (const actorKind of ['automation', 'integration', 'system'] as const) {
      const ctx = { ...owner, actorKind };
      await expect(setMemberRole(ctx, member.userId, { role: 'manager' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(clearMemberRole(ctx, member.userId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await role()).toBe('viewer');
    }
  });
});
