/**
 * F-151 (DB-08). A task edit works from the committed row. `customFields` is one blob that is
 * written whole, so an edit built from a row read before the lock would drop a field another
 * person saved in the same moment.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = await databaseReady(['pm.tasks']);

describe.skipIf(!ready)('two people edit one task', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let helper: DomainContext;
  let tasks: typeof import('./tasks');
  let projectId = '';

  beforeAll(async () => {
    tasks = await import('./tasks');
    const projects = await import('./projects');
    org = await createTestOrg('task-concurrency');
    owner = await org.member('owner', 'Maya Owner');
    helper = await org.member('admin', 'Ana Helper');
    projectId = (await projects.createProject(owner, { name: 'Edits', key: 'EDIT' })).id;
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  const stored = async (id: string) =>
    (
      await org.query<{ custom_fields: Record<string, unknown>; title: string; priority: string }>(
        'select custom_fields, title, priority from pm.tasks where id = $1',
        [id],
      )
    )[0]!;

  /**
   * Another request has written the task and not committed yet. The edit under test starts while it
   * holds the row, and it commits a moment later.
   */
  async function whileAnotherRequestWrites<T>(
    write: string,
    values: unknown[],
    edit: () => Promise<T>,
  ): Promise<T> {
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('begin');
      await other.query(write, values);
      const pending = edit();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await other.query('commit');
      return await pending;
    } finally {
      await other.end();
    }
  }

  const whileAnotherRequestSetsRegion = <T>(taskId: string, edit: () => Promise<T>) =>
    whileAnotherRequestWrites(
      `update pm.tasks set custom_fields = custom_fields || '{"region":"west"}'::jsonb where id = $1`,
      [taskId],
      edit,
    );

  it('keeps both custom fields when two people set different ones at the same time', async () => {
    const task = await tasks.createTask(owner, { projectId, title: 'Two editors' });
    await whileAnotherRequestSetsRegion(task.id, () =>
      tasks.updateTask(helper, task.id, { customFields: { tier: 'gold' } }),
    );
    expect((await stored(task.id)).custom_fields).toEqual({ region: 'west', tier: 'gold' });
  });

  it('keeps a custom field saved during a bulk edit', async () => {
    const task = await tasks.createTask(owner, { projectId, title: 'Bulk edit' });
    await whileAnotherRequestSetsRegion(task.id, () =>
      tasks.bulkUpdateTasks(helper, [task.id], { priority: 'high', customFields: { tier: 'silver' } }),
    );
    const row = await stored(task.id);
    expect(row.custom_fields).toEqual({ region: 'west', tier: 'silver' });
    expect(row.priority).toBe('high');
  });

  it('keeps both edits over many rounds of two people saving at once', async () => {
    const task = await tasks.createTask(owner, { projectId, title: 'Rounds' });
    for (let round = 1; round <= 15; round += 1) {
      await Promise.all([
        tasks.updateTask(owner, task.id, { customFields: { left: round } }),
        tasks.updateTask(helper, task.id, { customFields: { right: round } }),
      ]);
      expect((await stored(task.id)).custom_fields, `round ${round}`).toEqual({ left: round, right: round });
    }
  });

  it('F-161: a reorder names the status the task is in, not the one it was loaded with', async () => {
    const first = await tasks.createTask(owner, { projectId, title: 'First in the list' });
    const task = await tasks.createTask(owner, { projectId, title: 'Reordered' });
    const [other] = await org.query<{ id: string; name: string }>(
      'select id, name from pm.statuses where project_id = $1 and id <> $2 order by position limit 1',
      [projectId, task.statusId],
    );
    await whileAnotherRequestWrites(
      'update pm.tasks set status_id = $2 where id = $1',
      [task.id, other!.id],
      () => tasks.moveTask(helper, task.id, { beforeTaskId: first.id }),
    );
    const lines = await org.query<{ after: { statusName: string; direction: string } }>(
      "select after from pm.activity where task_id = $1 and verb = 'task.moved'",
      [task.id],
    );
    expect(lines.map((line) => line.after)).toEqual([
      expect.objectContaining({ statusName: other!.name, direction: 'up' }),
    ]);
  });

  it('F-161: a reorder keeps the parent another person gave the task in the same moment', async () => {
    const parent = await tasks.createTask(owner, { projectId, title: 'New parent' });
    const first = await tasks.createTask(owner, { projectId, title: 'Neighbor' });
    const task = await tasks.createTask(owner, { projectId, title: 'Becomes a subtask' });
    await whileAnotherRequestWrites(
      'update pm.tasks set parent_task_id = $2 where id = $1',
      [task.id, parent.id],
      () => tasks.moveTask(helper, task.id, { beforeTaskId: first.id }),
    );
    expect(await org.query('select parent_task_id from pm.tasks where id = $1', [task.id])).toEqual([
      { parent_task_id: parent.id },
    ]);
  });
});
