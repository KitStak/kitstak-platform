import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { db } from '@/server/db';
import { triageItems } from '@/server/db/schema';
import type { DomainContext } from './_shared';
import { listMyActivity, listProjectActivity, listTaskActivity } from './activity';
import { createProject } from './projects';
import {
  addDependency,
  createTask,
  getTaskDetail,
  listProjectDependencies,
  moveTaskToProject,
  removeDependency,
} from './tasks';
import { listTriage } from './triage';

const ready = await databaseReady();

/** F-190: a task names the tasks it is linked to only to people who can open them. */
describe.skipIf(!ready)('linked tasks in a project the reader cannot open', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let reader: DomainContext;
  let open: { readonly id: string };
  let secret: { readonly id: string };
  const make = (projectId: string, title: string) => createTask(owner, { projectId, title });

  beforeAll(async () => {
    org = await createTestOrg('linked-task-visibility');
    owner = await org.member('owner');
    reader = await org.member('member');
    open = await createProject(owner, { key: 'OPN', name: 'Open', visibility: 'org' });
    secret = await createProject(owner, { key: 'HID', name: 'Hidden', visibility: 'private' });
  });
  afterAll(async () => {
    await org?.destroy();
  });

  it('gives a count and nothing else about them', async () => {
    const task = await make(open.id, 'Middle');
    const near = await make(open.id, 'Near');
    const before = await make(secret.id, 'Quiet before');
    const after = await make(secret.id, 'Quiet after');
    await addDependency(owner, { blockingTaskId: near.id, blockedTaskId: task.id });
    await addDependency(owner, { blockingTaskId: before.id, blockedTaskId: task.id });
    await addDependency(owner, { blockingTaskId: task.id, blockedTaskId: after.id });

    const full = await getTaskDetail(owner, task.id);
    expect(full.blockedBy.map((dep) => dep.task.title).sort()).toEqual(['Near', 'Quiet before']);
    expect(full.blocking.map((dep) => dep.task.title)).toEqual(['Quiet after']);
    expect(full).toMatchObject({ hiddenBlockedByCount: 0, hiddenBlockingCount: 0 });

    const seen = await getTaskDetail(reader, task.id);
    expect(seen.blockedBy.map((dep) => dep.task.title)).toEqual(['Near']);
    expect(seen.blocking).toEqual([]);
    expect(seen).toMatchObject({ hiddenBlockedByCount: 1, hiddenBlockingCount: 1 });
    const text = JSON.stringify(seen);
    for (const part of ['Quiet', 'HID-', secret.id, before.id, after.id]) expect(text).not.toContain(part);
  });

  it('leaves them out of the timeline links', async () => {
    const task = await make(open.id, 'On the timeline');
    const near = await make(open.id, 'Also on it');
    const hidden = await make(secret.id, 'Not on it');
    await addDependency(owner, { blockingTaskId: near.id, blockedTaskId: task.id });
    await addDependency(owner, { blockingTaskId: hidden.id, blockedTaskId: task.id });
    const blockers = async (ctx: DomainContext) =>
      (await listProjectDependencies(ctx, open.id))
        .filter((dep) => dep.blockedTaskId === task.id)
        .map((dep) => dep.blockingTaskId)
        .sort();
    expect(await blockers(owner)).toEqual([near.id, hidden.id].sort());
    expect(await blockers(reader)).toEqual([near.id]);
  });

  it('leaves their key out of the history', async () => {
    const task = await make(open.id, 'With history');
    const near = await make(open.id, 'Known');
    const hidden = await make(secret.id, 'Unknown');
    await addDependency(owner, { blockingTaskId: near.id, blockedTaskId: task.id });
    await addDependency(owner, { blockingTaskId: hidden.id, blockedTaskId: task.id });
    const added = async (ctx: DomainContext) =>
      (await listTaskActivity(ctx, task.id)).items
        .filter((item) => item.verb === 'task.dependency_added')
        .map((item) => (item.after as { key?: string }).key);
    expect((await added(owner)).sort()).toEqual([hidden.key, near.key].sort());
    expect((await added(reader)).sort()).toEqual([near.key, undefined]);
    // The event still says which way the link goes, so it reads "this waits on another task".
    const rows = (await listTaskActivity(reader, task.id)).items;
    expect(
      rows.filter((r) => r.verb === 'task.dependency_added').every((r) => 'blockedBy' in (r.after as object)),
    ).toBe(true);
    expect(JSON.stringify(await listProjectActivity(reader, open.id))).not.toContain(hidden.key);
    expect(JSON.stringify(await listMyActivity(owner))).toContain(hidden.key);
  });

  it('leaves out a subtask that stayed behind when its parent moved', async () => {
    const top = await make(secret.id, 'Top');
    const child = await createTask(owner, { projectId: secret.id, title: 'Child', parentTaskId: top.id });
    const grandchild = await createTask(owner, {
      projectId: secret.id,
      title: 'Grandchild',
      parentTaskId: child.id,
    });
    await moveTaskToProject(owner, top.id, open.id);
    const titles = async (ctx: DomainContext) =>
      (await getTaskDetail(ctx, child.id)).subtasks.map((task) => task.title);
    expect(await titles(owner)).toEqual(['Grandchild']);
    expect(await titles(reader)).toEqual([]);
    expect(JSON.stringify(await getTaskDetail(reader, child.id))).not.toContain(grandchild.id);
  });

  it('stops naming a task that moved to a project the reader cannot open', async () => {
    const task = await make(open.id, 'Stays');
    const goes = await make(open.id, 'Goes away');
    await addDependency(owner, { blockingTaskId: goes.id, blockedTaskId: task.id });
    expect((await getTaskDetail(reader, task.id)).blockedBy).toHaveLength(1);
    await moveTaskToProject(owner, goes.id, secret.id);
    expect(await getTaskDetail(reader, task.id)).toMatchObject({ blockedBy: [], hiddenBlockedByCount: 1 });
  });

  it('does not name the task a request became once it moved out of reach', async () => {
    const task = await make(open.id, 'From a request');
    await db.insert(triageItems).values({
      orgId: owner.orgId,
      projectId: open.id,
      title: 'A request',
      source: 'manual',
      state: 'accepted',
      taskId: task.id,
    });
    const linked = async (ctx: DomainContext) =>
      (await listTriage(ctx, { id: open.id }, 'decided')).items.map((item) => item.task?.title ?? null);
    expect(await linked(reader)).toEqual(['From a request']);
    await moveTaskToProject(owner, task.id, secret.id);
    expect(await linked(owner)).toEqual(['From a request']);
    expect(await linked(reader)).toEqual([null]);
  });

  it('keeps the links of a task whose other end the reader can open', async () => {
    const task = await make(open.id, 'Waits');
    const near = await make(open.id, 'First');
    const detail = await addDependency(reader, { blockingTaskId: near.id, blockedTaskId: task.id });
    expect(detail).toMatchObject({ hiddenBlockedByCount: 0, blockedBy: [{ task: { key: near.key } }] });
    await removeDependency(reader, detail.blockedBy[0]!.id);
    expect(await getTaskDetail(reader, task.id)).toMatchObject({ blockedBy: [], hiddenBlockedByCount: 0 });
  });
});
