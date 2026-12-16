import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { db } from '@/server/db';
import { listMyActivity, listProjectActivity, listTaskActivity, logActivity } from './activity';
import { createGoal, linkGoalProject } from './goals';
import { checkInGoal } from './portfolio';
import { createProject } from './projects';
import { createTask, moveTaskToProject } from './tasks';

it.skipIf(!(await databaseReady()))(
  'T-08 checks current and original projects before paging task, project and personal activity',
  async () => {
    const org = await createTestOrg('activity-visibility');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const source = await createProject(owner, { key: 'SRC', name: 'Source', visibility: 'org' });
      const target = await createProject(owner, { key: 'DST', name: 'Destination', visibility: 'org' });
      const scoped = (project: string) => ({
        ...actor,
        orgRole: 'guest' as const,
        assignments: [
          { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [project] } },
        ] as const,
      });
      const original = scoped(source.id);
      const destination = scoped(target.id);
      const goal = await createGoal(actor, { name: 'Shared progress' });
      await linkGoalProject(actor, goal.id, source.id, true);
      await linkGoalProject(actor, goal.id, target.id, true);
      await checkInGoal(actor, goal.id, { health: 'on_track', note: 'Mixed snapshot' });
      expect(await listMyActivity(actor)).toContainEqual(
        expect.objectContaining({ verb: 'goal.checked_in' }),
      );
      expect(await listMyActivity(original)).toEqual([]);
      const kept = await createTask(actor, { projectId: source.id, title: 'Still visible' });
      const run = {
        entityType: 'automation',
        verb: 'automation.ran',
        taskId: kept.id,
        projectId: source.id,
      };
      const meta = { name: 'Destination', status: 'success', summary: 'Created DST-1' };
      await logActivity(db, { ...owner, actorKind: 'automation' }, [
        { ...run, meta },
        { ...run, meta: { ...meta, global: false, targetProjectIds: [target.id] } },
        { ...run, meta: { ...meta, global: true, targetProjectIds: [] } },
      ]);
      const runs = { verbs: ['automation.ran'] };
      expect((await listProjectActivity(owner, source.id, runs)).items).toHaveLength(3);
      expect((await listProjectActivity(original, source.id, runs)).items.map((e) => e.meta)).toEqual([
        { status: 'success' },
      ]);
      const task = await createTask(actor, { projectId: source.id, title: 'Source history' });
      await createTask(actor, { projectId: source.id, title: 'Child history', parentTaskId: task.id });
      await moveTaskToProject(owner, task.id, target.id);
      expect((await listTaskActivity(owner, task.id)).items.map((e) => e.verb)).toEqual(
        expect.arrayContaining(['task.created', 'task.moved_project']),
      );
      expect.soft((await listTaskActivity(destination, task.id)).items).toEqual([]);
      expect
        .soft((await listProjectActivity(destination, target.id, { verbs: ['task.moved_project'] })).items)
        .toEqual([]);
      expect.soft(await listMyActivity(destination)).toEqual([]);
      expect.soft(await listMyActivity(original, 1)).toMatchObject([{ taskId: kept.id }]);
      const page = await listProjectActivity(original, source.id, { limit: 1, verbs: ['task.created'] });
      expect.soft(page).toMatchObject({ items: [{ taskId: kept.id }], nextCursor: null });
      expect.soft(await listMyActivity({ ...actor, assignments: [] })).toEqual([]);
    } finally {
      await org.destroy();
    }
  },
);
