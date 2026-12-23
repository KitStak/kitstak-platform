/**
 * Every Projects path that makes someone a project owner goes through the common rule for sensitive permissions
 * (AZ-22, PERMISSION_REGISTRY.md section 5.7) while Projects reads Core roles. Skipped when no database answers.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { assignTemplate } from '@kitstak/permissions';
import { createTestOrg, databaseReady } from '@/test/db';
import {
  addProjectMembers,
  createProject,
  listProjectMembers,
  updateProject,
  updateProjectMemberRole,
} from './projects';

const ready = await databaseReady();
afterEach(() => vi.unstubAllEnvs());

it.skipIf(!ready)(
  'asks an organization owner or admin with a recent sign in before anyone becomes a project owner',
  { timeout: 60_000 },
  async () => {
    const org = await createTestOrg('owner-grant');
    try {
      const base = await org.member('owner', 'Grant Owner');
      const them = await org.member('member', 'Grant Target');
      const other = await org.member('member', 'Grant Other');
      const fresh = { ...base, coreAssignments: [assignTemplate('core.owner')], signedInAt: new Date() };
      const stale = { ...fresh, signedInAt: new Date(Date.now() - 16 * 60_000) };
      const project = await createProject(base, { key: 'OWN', name: 'Owner grants' });
      const ownersOf = async () =>
        (await listProjectMembers(base, project.id))
          .filter((m) => m.role === 'owner')
          .map((m) => m.userId)
          .sort();
      const refused = { code: 'FORBIDDEN', message: expect.stringContaining('sign in again') };

      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
      const owner = [{ userId: them.userId, role: 'owner' as const }];
      await expect(addProjectMembers(stale, project.id, owner)).rejects.toMatchObject(refused);
      await expect(updateProject(stale, project.id, { ownerId: them.userId })).rejects.toMatchObject(refused);
      await expect(
        createProject(stale, { key: 'OW2', name: 'Second', ownerId: them.userId }),
      ).rejects.toMatchObject(refused);
      await expect(createProject(stale, { key: 'OW3', name: 'Third', members: owner })).rejects.toMatchObject(
        refused,
      );
      await expect(
        addProjectMembers({ ...fresh, actorKind: 'integration' }, project.id, owner),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await ownersOf()).toEqual([base.userId]);

      // A role with nothing sensitive needs no recent sign in. Promoting it does.
      await addProjectMembers(stale, project.id, [{ userId: them.userId, role: 'editor' }]);
      await expect(updateProjectMemberRole(stale, project.id, them.userId, 'owner')).rejects.toMatchObject(
        refused,
      );
      expect(await ownersOf()).toEqual([base.userId]);

      await updateProjectMemberRole(fresh, project.id, them.userId, 'owner');
      await addProjectMembers(fresh, project.id, [{ userId: other.userId, role: 'owner' }]);
      expect(await ownersOf()).toEqual([base.userId, them.userId, other.userId].sort());

      // The earlier role model is unchanged (open item 2).
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
      await updateProjectMemberRole(stale, project.id, other.userId, 'editor');
      await updateProjectMemberRole(stale, project.id, other.userId, 'owner');
      expect(await ownersOf()).toHaveLength(3);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);
