import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { db } from '@/server/db';
import { formSubmissions } from '@/server/db/schema';
import { createForm, listFormSubmissions } from './forms';
import { createProject } from './projects';
import { createTask, moveTaskToProject } from './tasks';
import { getRunningTimer, startTimer, stopTimer, updateTimeEntry, deleteTimeEntry } from './time';

it.skipIf(!(await databaseReady()))(
  'T-08 hides moved tasks from timers and form submissions while retaining answers and safe timer stop',
  async () => {
    const org = await createTestOrg('moved-task-visibility');
    try {
      const owner = await org.member('owner');
      const actor = await org.member('member');
      const source = await createProject(owner, { key: 'SRC', name: 'Source', visibility: 'org' });
      const target = await createProject(owner, { key: 'DST', name: 'Destination', visibility: 'private' });
      const task = await createTask(owner, { projectId: source.id, title: 'Request' });
      const form = await createForm(owner, {
        projectId: source.id,
        name: 'Intake',
        fields: [{ id: 'q', label: 'Request', type: 'short_text', required: true }],
      });
      const data = { q: 'Original answer' };
      await db.insert(formSubmissions).values({ orgId: actor.orgId, formId: form.id, taskId: task.id, data });
      const timer = await startTimer(actor, task.id);
      expect(await getRunningTimer(actor)).toMatchObject({ id: timer.id, task: { title: task.title } });
      expect(await listFormSubmissions(actor, form.id)).toMatchObject([
        { taskId: task.id, taskTitle: task.title },
      ]);
      const moved = await moveTaskToProject(owner, task.id, target.id);
      const adminFor = (ids: string[]) => ({
        ...actor,
        orgRole: 'guest' as const,
        assignments: [
          { app: 'projects', role: 'projects.admin', permissions: [], scopes: { project: ids } },
        ] as const,
      });
      const privileged = adminFor([source.id, target.id]);
      expect(await listFormSubmissions(owner, form.id)).toMatchObject([
        { data, taskId: task.id, taskKey: moved.key },
      ]);
      expect(await getRunningTimer(privileged)).toMatchObject({ id: timer.id, projectId: target.id });
      for (const restricted of [actor, adminFor([source.id])]) {
        expect(await listFormSubmissions(restricted, form.id)).toMatchObject([
          { data, taskId: null, taskTitle: null, taskKey: null },
        ]);
        expect(await getRunningTimer(restricted)).toBeNull();
      }
      expect(await getRunningTimer({ ...actor, assignments: [] })).toBeNull();
      await expect(updateTimeEntry(actor, timer.id, { note: 'Changed' })).rejects.toThrow('That time entry');
      await expect(deleteTimeEntry(actor, timer.id)).rejects.toThrow('That time entry');
      expect(await stopTimer(actor)).toBeNull();
      expect(await getRunningTimer(privileged)).toBeNull();
      expect(await updateTimeEntry(privileged, timer.id, { note: 'Updated' })).toMatchObject({
        note: 'Updated',
      });
    } finally {
      await org.destroy();
    }
  },
);
