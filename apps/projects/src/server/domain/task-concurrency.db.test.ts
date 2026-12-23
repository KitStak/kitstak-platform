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
   * Another request has saved custom field `region` on the task and not committed yet. The edit
   * under test starts while it holds the row, and it commits a moment later.
   */
  async function whileAnotherRequestSetsRegion<T>(taskId: string, edit: () => Promise<T>): Promise<T> {
    const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('begin');
      await other.query(
        `update pm.tasks set custom_fields = custom_fields || '{"region":"west"}'::jsonb where id = $1`,
        [taskId],
      );
      const pending = edit();
      await new Promise((resolve) => setTimeout(resolve, 400));
      await other.query('commit');
      return await pending;
    } finally {
      await other.end();
    }
  }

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
});
