import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { addProjectMembers, createProject, updateProject } from './projects';
import { createSpace, listSpaces, updateSpace } from './spaces';
import {
  addKeyResult,
  createGoal,
  getGoal,
  linkGoalProject,
  listGoals,
  updateKeyResult,
  deleteKeyResult,
  deleteGoal,
  restoreGoal,
} from './goals';
import { checkInGoal, listGoalCheckIns } from './portfolio';
import { search } from './search';
import { createDashboard, getDashboard, listDashboards } from './views';

it.skipIf(!(await databaseReady()))(
  'T-08 restricts Projects workspace goals, progress, check-ins, search, spaces and dashboards to visible projects',
  async () => {
    const org = await createTestOrg('workspace-visibility');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const a = await createSpace(owner, { name: 'Shared' });
      const b = await createSpace(owner, { name: 'Secret', isPrivate: true });
      const x = await createProject(owner, { key: 'ONE', name: 'Visible', spaceId: a.id, visibility: 'org' });
      const y = await createProject(owner, {
        key: 'TWO',
        name: 'Hidden',
        spaceId: b.id,
        visibility: 'private',
      });
      const hidden = await createGoal(owner, {
        name: 'Secret goal',
        description: 'Private',
        progressMode: 'manual',
        manualProgress: 100,
      });
      await linkGoalProject(owner, hidden.id, y.id, true);
      const mixed = await createGoal(owner, {
        name: 'Mixed goal',
        parentGoalId: hidden.id,
        progressMode: 'key_results',
      });
      await linkGoalProject(owner, mixed.id, x.id, true);
      await linkGoalProject(owner, mixed.id, y.id, true);
      await addKeyResult(owner, mixed.id, { name: 'Visible result', currentValue: 60, targetValue: 100 });
      await addKeyResult(owner, mixed.id, { name: 'Secret result', projectId: y.id });
      const child = await createGoal(owner, {
        name: 'Secret child',
        parentGoalId: mixed.id,
        progressMode: 'manual',
        manualProgress: 100,
      });
      await addKeyResult(owner, child.id, { name: 'Secret result', projectId: y.id });
      await createGoal(owner, { name: 'Unlinked' });
      await checkInGoal(owner, mixed.id, { health: 'on_track', note: 'Secret snapshot' });
      const visible = await createDashboard(owner, { name: 'Visible', projectId: x.id });
      const secret = await createDashboard(owner, { name: 'Secret', projectId: y.id });
      await createDashboard(owner, { name: 'Workspace' });
      const scoped = {
        ...actor,
        orgRole: 'guest' as const,
        assignments: [
          { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [x.id] } },
        ] as const,
      };
      const guest = {
        ...scoped,
        assignments: [
          { app: 'projects', role: 'projects.guest', permissions: [], scopes: { project: 'all' } },
        ] as const,
      };
      const revoked = { ...actor, assignments: [] };
      for (const c of [revoked, guest]) {
        expect(await listGoals(c)).toEqual([]);
        expect(await listSpaces(c)).toEqual([]);
        expect(await listDashboards(c)).toEqual([]);
      }
      await addProjectMembers(owner, x.id, [{ userId: actor.userId, role: 'viewer' }]);
      expect(await listGoals(revoked)).toEqual([]);
      for (const c of [guest, scoped]) {
        expect(await listGoals(c)).toMatchObject([
          {
            id: mixed.id,
            parentGoalId: null,
            projectIds: [x.id],
            keyResults: [{ name: 'Visible result' }],
            progress: 60,
          },
        ]);
        expect((await search(c, 'Secret')).goals).toEqual([]);
        await expect(getGoal(c, hidden.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        for (const id of [hidden.id, mixed.id])
          await expect(listGoalCheckIns(c, id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(await listSpaces(c)).toMatchObject([{ id: a.id, projectCount: 1 }]);
        expect(await listDashboards(c)).toMatchObject([{ id: visible.id }]);
        await expect(getDashboard(c, secret.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      expect(await listGoalCheckIns(owner, mixed.id)).toMatchObject([{ note: 'Secret snapshot' }]);
      expect(await listGoals(owner)).toHaveLength(4);
      expect(await listDashboards(owner)).toHaveLength(3);
      await expect(updateSpace(actor, b.id, { name: 'Leaked' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const secretResult = (await getGoal(owner, mixed.id)).keyResults.find((kr) => kr.projectId === y.id)!;
      await expect(updateKeyResult(actor, secretResult.id, { projectId: null })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(deleteKeyResult(actor, secretResult.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await deleteGoal(owner, child.id);
      await expect(restoreGoal(actor, child.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(getGoal(owner, child.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(updateProject(actor, x.id, { spaceId: b.id })).rejects.toThrow(
        'That space no longer exists.',
      );
      const own = await createSpace(actor, { name: 'Mine', isPrivate: true });
      expect(await listSpaces(actor)).toContainEqual(own);
    } finally {
      await org.destroy();
    }
  },
);
