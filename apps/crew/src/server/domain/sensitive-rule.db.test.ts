/**
 * The common rule for sensitive permissions in Crew (AZ-22, PERMISSION_REGISTRY.md section 5.7): a new default
 * member role holds no sensitive permission, and only a signed in person changes a role. Runs with the database
 * guard on. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { setMemberRole } from './roles';
import { ensureSetup, loadSettings } from './settings';
import { updateGeneralSettings, type GeneralSettingsInput } from './sites';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Crew and the common rule for sensitive permissions', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let general: GeneralSettingsInput;

  beforeAll(async () => {
    org = await createTestOrg('crew-sensitive-rule');
    owner = await org.member('owner', 'Rule Owner');
    member = await org.member('member', 'Rule Member');
    await ensureSetup(owner.orgId, { timezone: 'America/New_York' });
    const now = await loadSettings(owner.orgId);
    general = {
      weekStart: now.weekStart,
      pinLength: now.pinLength as 4 | 6,
      numberPrefixTemp: now.numberPrefixTemp,
      defaultMemberRole: now.defaultMemberRole,
      defaultTimezone: now.defaultTimezone,
      agencyLinks: now.agencyLinks,
    };
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('refuses a new default role that holds sensitive permissions, even from the owner', async () => {
    await expect(
      updateGeneralSettings(owner, { ...general, defaultMemberRole: 'supervisor' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      fields: { defaultMemberRole: expect.stringContaining('sensitive') },
    });
    expect((await loadSettings(owner.orgId)).defaultMemberRole).toBe('none');
  });

  it('accepts the default roles that hold nothing sensitive', async () => {
    for (const role of ['lead', 'viewer', 'none'])
      expect(
        (await updateGeneralSettings(owner, { ...general, defaultMemberRole: role })).defaultMemberRole,
      ).toBe(role);
  });

  it('keeps a supervisor default saved before the rule, so other settings still save', async () => {
    await org.query("update crew.settings set default_member_role = 'supervisor' where org_id = $1", [
      org.orgId,
    ]);
    const saved = await updateGeneralSettings(owner, {
      ...general,
      defaultMemberRole: 'supervisor',
      weekStart: (general.weekStart + 1) % 7,
    });
    expect(saved).toMatchObject({ defaultMemberRole: 'supervisor', weekStart: (general.weekStart + 1) % 7 });
    // Once changed away, it cannot come back.
    await updateGeneralSettings(owner, { ...general, defaultMemberRole: 'none' });
    await expect(
      updateGeneralSettings(owner, { ...general, defaultMemberRole: 'supervisor' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('never lets a device, an integration or a job change a role', async () => {
    for (const actorKind of ['device', 'integration', 'system'] as const)
      await expect(
        setMemberRole({ ...owner, actorKind }, { userId: member.userId, role: 'admin' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const rows = await org.query('select role from crew.member_roles where org_id = $1 and user_id = $2', [
      org.orgId,
      member.userId,
    ]);
    expect(rows).toEqual([]);
    expect((await setMemberRole(owner, { userId: member.userId, role: 'viewer' })).role).toBe('viewer');
  });
});
