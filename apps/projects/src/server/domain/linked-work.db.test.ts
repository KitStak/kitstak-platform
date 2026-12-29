/** F-244: what sibling apps read about linked work counts live work the reader can see, builds included. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = await databaseReady(['pm.integration_links', 'pm.builds']);
const ORDER = 'SO-1001';

describe.skipIf(!ready)('Work linked to one record of another app', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let guest: DomainContext;
  let domain: typeof import('./index');
  let taskId = '';

  const link = (target: { projectId?: string; taskId?: string }) =>
    org.query(
      `insert into pm.integration_links (org_id, project_id, task_id, target_type, target_id, cached_title)
       values ($1, $2, $3, 'wms_order', $4, 'Order')`,
      [org.orgId, target.projectId ?? null, target.taskId ?? null, ORDER],
    );
  const seen = async (ctx: DomainContext) => {
    const counts = (await domain.countLinkedWork(ctx, 'wms_order', [ORDER]))[ORDER];
    const work = await domain.findLinkedWork(ctx, 'wms_order', ORDER);
    // The badge and the list behind it always say the same.
    expect(counts ?? { tasks: 0, projects: 0 }).toEqual({
      tasks: work.tasks.length,
      projects: work.projects.length,
    });
    return { tasks: work.tasks.length, projects: work.projects.length };
  };

  beforeAll(async () => {
    domain = await import('./index');
    org = await createTestOrg('linked-work');
    owner = await org.member('owner');
    guest = await org.member('guest');
    const project = await domain.createProject(owner, { key: 'LINK', name: 'Linked', visibility: 'private' });
    taskId = (await domain.createTask(owner, { projectId: project.id, title: 'Pack it' })).id;
    const { createFixtureProgram } = await import('./programs/fixture');
    await createFixtureProgram(owner, { key: 'KITS', startDate: '2026-11-25' });
    const [build] = await org.query<{ id: string; program: string }>(
      `select b.task_id::text as id, b.program_id::text as program from pm.builds b where b.org_id = $1 limit 1`,
      [org.orgId],
    );
    await link({ projectId: project.id });
    await link({ taskId });
    await link({ taskId: build!.id });
    await link({ projectId: build!.program });
  });
  afterAll(async () => org?.destroy());

  it('counts the build of a program as a task, and no program as a project', async () => {
    expect(await seen(owner)).toEqual({ tasks: 2, projects: 1 });
  });

  it('leaves out a deleted task', async () => {
    await domain.deleteTasks(owner, [taskId]);
    expect(await seen(owner)).toEqual({ tasks: 1, projects: 1 });
  });

  it('says nothing to a guest who is on none of it', async () => {
    expect(await seen(guest)).toEqual({ tasks: 0, projects: 0 });
    expect(await domain.hasVisibleLink(guest, 'wms_order', ORDER)).toBe(false);
    expect(await domain.hasVisibleLink(owner, 'wms_order', ORDER)).toBe(true);
  });
});
