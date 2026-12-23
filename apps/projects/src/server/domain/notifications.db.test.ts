/** The Projects inbox: what a person sees, counts, reads, puts away and gets back (CORE-17). */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { db } from '@/server/db';
import type { DomainContext } from './_shared';
import { addComment, deleteComment } from './comments';
import { ensureDueReminders } from './due-reminders';
import {
  archiveNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  notify,
  unreadCount,
} from './notifications';
import { createProject } from './projects';
import { createTask } from './tasks';

const ready = await databaseReady();

describe.skipIf(!ready)('the Projects inbox', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let project: Awaited<ReturnType<typeof createProject>>;

  beforeAll(async () => {
    org = await createTestOrg('inbox');
    owner = await org.member('owner');
    project = await createProject(owner, { name: 'Inbox', key: 'INB', visibility: 'org' });
  });
  afterAll(async () => {
    await org?.destroy();
  });

  const tell = (to: DomainContext, title: string, extra: object = {}) =>
    notify(db, owner, {
      recipients: [to.userId],
      kind: 'mention',
      title,
      body: 'Some words',
      url: '/p/INB',
      projectId: project.id,
      ...extra,
    });

  it('lists what was sent, newest first, with its words, link and record', async () => {
    const reader = await org.member('member');
    const task = await createTask(owner, { projectId: project.id, title: 'Pack' });
    expect(await tell(reader, 'First')).toBe(1);
    expect(await tell(reader, 'Second', { taskId: task.id, kind: 'comment' })).toBe(1);
    const page = await listNotifications(reader);
    expect(page.items.map((item) => item.title)).toEqual(['Second', 'First']);
    expect(page.items[0]).toMatchObject({
      kind: 'comment',
      actorId: owner.userId,
      projectId: project.id,
      taskId: task.id,
      commentId: null,
      body: 'Some words',
      url: '/p/INB',
      readAt: null,
      archivedAt: null,
    });
    expect(page).toMatchObject({
      unread: 2,
      nextCursor: null,
      counts: { all: 2, unread: 2, mentions: 1, comments: 1, assigned: 0, due: 0, programs: 0, archived: 0 },
    });
  });

  it('pages with a cursor', async () => {
    const reader = await org.member('member');
    for (const title of ['One', 'Two', 'Three']) await tell(reader, title);
    const first = await listNotifications(reader, { limit: 2 });
    expect(first.items.map((item) => item.title)).toEqual(['Three', 'Two']);
    expect(first.nextCursor).toBe(first.items[1]?.createdAt);
    const next = await listNotifications(reader, { limit: 2, before: first.nextCursor ?? undefined });
    expect(next.items.map((item) => item.title)).toEqual(['One']);
    expect(next.nextCursor).toBeNull();
  });

  it('marks read and unread, and puts away and back without touching the read state', async () => {
    const reader = await org.member('member');
    await tell(reader, 'Undo me');
    const id = (await listNotifications(reader)).items[0]?.id ?? '';
    await markNotificationsRead(reader, [id]);
    expect(await unreadCount(reader)).toBe(0);
    await markNotificationsRead(reader, [id], false);
    expect(await unreadCount(reader)).toBe(1);
    await archiveNotifications(reader, [id]);
    expect(await unreadCount(reader)).toBe(0);
    expect((await listNotifications(reader)).items).toEqual([]);
    const away = await listNotifications(reader, { filter: 'archived' });
    expect(away.items).toMatchObject([{ id, readAt: null }]);
    expect(away.counts).toMatchObject({ all: 0, archived: 1 });
    await archiveNotifications(reader, [id], false);
    expect((await listNotifications(reader, { filter: 'unread' })).items).toMatchObject([
      { id, readAt: null, archivedAt: null },
    ]);
    expect(await markAllNotificationsRead(reader)).toBe(1);
    expect(await markAllNotificationsRead(reader)).toBe(0);
  });

  it('changes nothing in another person list', async () => {
    const reader = await org.member('member');
    const other = await org.member('member');
    await tell(reader, 'Mine');
    const id = (await listNotifications(reader)).items[0]?.id ?? '';
    await markNotificationsRead(other, [id]);
    await archiveNotifications(other, [id]);
    expect((await listNotifications(other)).items).toEqual([]);
    expect((await listNotifications(reader)).items).toMatchObject([{ id, readAt: null, archivedAt: null }]);
  });

  it('drops a notice about a deleted comment and a task that is gone for good', async () => {
    const reader = await org.member('member');
    const task = await createTask(owner, { projectId: project.id, title: 'Gone soon' });
    const comment = await addComment(owner, { taskId: task.id, body: '<p>Hello</p>' });
    await tell(reader, 'About the comment', { taskId: task.id, commentId: comment.id });
    await tell(reader, 'About the task', { taskId: task.id });
    expect(await unreadCount(reader)).toBe(2);
    await deleteComment(owner, comment.id);
    expect((await listNotifications(reader)).items.map((item) => item.title)).toEqual(['About the task']);
    await db.execute(sql`delete from pm.tasks where id = ${task.id}::uuid`);
    expect((await listNotifications(reader)).items).toEqual([]);
  });

  it('reminds once about a task that is overdue', async () => {
    const reader = await org.member('member');
    const task = await createTask(owner, { projectId: project.id, title: 'Late', assigneeId: reader.userId });
    await db.execute(sql`update pm.tasks set due_date = current_date - 2 where id = ${task.id}::uuid`);
    expect(await ensureDueReminders(reader, { force: true })).toBe(1);
    expect(await ensureDueReminders(reader, { force: true })).toBe(0);
    const due = await listNotifications(reader, { filter: 'due' });
    expect(due.items).toMatchObject([
      { kind: 'overdue', title: `INB-${task.number} is overdue`, body: 'Late', taskId: task.id },
    ]);
    expect(due.counts).toMatchObject({ due: 1, assigned: 1 });
  });

  it('shows a row written straight to pm.notifications, as the CRM and WMS bridge does', async () => {
    const reader = await org.member('member');
    const id = randomUUID();
    await db.execute(sql`
      insert into pm.notifications (id, org_id, user_id, actor_id, kind, project_id, title, body, url)
      values (${id}::uuid, ${org.orgId}::uuid, ${reader.userId}::uuid, ${owner.userId}::uuid, 'assigned',
              ${project.id}::uuid, 'From the CRM', 'From CRM: Deal', '/p/INB/1')`);
    expect((await listNotifications(reader, { filter: 'assigned' })).items).toMatchObject([
      { id, title: 'From the CRM', body: 'From CRM: Deal', url: '/p/INB/1', actorId: owner.userId },
    ]);
  });
});
