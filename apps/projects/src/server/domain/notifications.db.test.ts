/** The Projects inbox: what a person sees, counts, reads, puts away and gets back (CORE-17). */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hasReadNotifications, settledNotifications } from '@kitstak/notifications';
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
    const next = await listNotifications(reader, { limit: 2, before: first.nextCursor ?? undefined });
    expect(next.items.map((item) => item.title)).toEqual(['One']);
    expect(next.nextCursor).toBeNull();
  });

  it('shows every notification once when several were made at the same moment (F-215)', async () => {
    const reader = await org.member('member');
    const titles = ['One', 'Two', 'Three', 'Four', 'Five'];
    for (const title of titles) await tell(reader, title);
    // Two moments inside one millisecond: a cursor in milliseconds cannot tell them apart.
    await db.execute(sql`update core.notification_items set created_at =
        case when params ->> 'title' in ('One', 'Two') then timestamptz '2026-12-01 10:00:00.123400+00'
          else timestamptz '2026-12-01 10:00:00.123900+00' end
      where org_id = ${reader.orgId}::uuid and user_id = ${reader.userId}::uuid`);
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < titles.length; page += 1) {
      const { items, nextCursor } = await listNotifications(reader, { limit: 1, before });
      seen.push(...items.map((item) => item.title));
      before = nextCursor ?? undefined;
    }
    expect(before).toBeUndefined();
    expect(seen.toSorted()).toEqual(titles.toSorted());
    expect(new Set(seen.slice(3))).toEqual(new Set(['One', 'Two']));
  });

  it('still takes the time alone that an open page of the earlier release sends, and refuses anything else', async () => {
    const reader = await org.member('member');
    for (const title of ['Old', 'New']) await tell(reader, title);
    const [newest] = (await listNotifications(reader)).items;
    const next = await listNotifications(reader, { before: newest?.createdAt });
    expect(next.items.map((item) => item.title)).toEqual(['Old']);
    for (const before of ['nonsense', `${newest?.createdAt}_nonsense`, `nonsense_${newest?.id}`])
      await expect(listNotifications(reader, { before })).rejects.toMatchObject({ code: 'VALIDATION' });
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

  const items = async (reader: DomainContext) =>
    (
      await db.execute<{ id: string; app: string; read: boolean; away: boolean }>(sql`
        select id, app, read_at is not null as read, archived_at is not null as away
          from core.notification_items where user_id = ${reader.userId}::uuid order by created_at`)
    ).rows;

  it('keeps one row in the service for each notice, and drops it with the task', async () => {
    const reader = await org.member('member');
    const task = await createTask(owner, { projectId: project.id, title: 'Shared' });
    await tell(reader, 'In the service', { taskId: task.id });
    const [item, ...more] = await items(reader);
    expect(more).toEqual([]);
    expect(item).toMatchObject({ app: 'projects', read: false, away: false });
    await db.execute(sql`delete from pm.tasks where id = ${task.id}::uuid`);
    expect(await items(reader)).toEqual([]);
  });

  it('tells the email job what was read or put away in the inbox', async () => {
    const reader = await org.member('member');
    for (const title of ['Read', 'Away', 'New']) await tell(reader, title);
    const byTitle = new Map((await listNotifications(reader)).items.map((item) => [item.title, item.id]));
    const scope = { orgId: org.orgId, app: 'projects', userId: reader.userId } as const;
    await archiveNotifications(reader, [byTitle.get('Away')!]);
    expect(await hasReadNotifications(db, scope)).toBe(false);
    await markNotificationsRead(reader, [byTitle.get('Read')!]);
    expect(await hasReadNotifications(db, scope)).toBe(true);
    expect(await settledNotifications(db, scope, [...byTitle.values()])).toEqual(
      new Set([byTitle.get('Read'), byTitle.get('Away')]),
    );
  });

  it('carries forward what the earlier release reads, and never undoes the new inbox', async () => {
    const reader = await org.member('member');
    await tell(reader, 'Old tab');
    await tell(reader, 'New tab');
    const [oldTab, newTab] = await items(reader);
    await db.execute(sql`update pm.notifications set read_at = now() where id = ${oldTab!.id}::uuid`);
    await markNotificationsRead(reader, [newTab!.id]);
    await db.execute(sql`update pm.notifications set read_at = null where id = ${newTab!.id}::uuid`);
    expect((await items(reader)).map((item) => item.read)).toEqual([true, true]);
  });

  it('copies the rows that exist once, with their ids', async () => {
    const reader = await org.member('member');
    await tell(reader, 'Before the move');
    const [before] = await items(reader);
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      await client.query('delete from core.notification_items where user_id = $1', [reader.userId]);
      const backfill = readFileSync(resolve(process.cwd(), 'drizzle/0021_core_notifications.sql'), 'utf8')
        .split('--> statement-breakpoint')
        .at(-1)!;
      await client.query(backfill);
      await client.query(backfill);
      const found = await client.query('select id, params from core.notification_items where user_id = $1', [
        reader.userId,
      ]);
      expect(found.rows).toMatchObject([
        { id: before!.id, params: { title: 'Before the move', projectId: project.id, taskId: null } },
      ]);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });

  it('stores words that were cut in the middle of an emoji', async () => {
    const reader = await org.member('member');
    expect(await tell(reader, `${'a'.repeat(299)}\u{1F600}`)).toBe(1);
    expect((await listNotifications(reader)).items[0]!.title).toBe(`${'a'.repeat(299)}\uFFFD`);
  });

  it('lets a login with no right to the service delete a person, with their notices', async () => {
    const reader = await org.member('member');
    await tell(reader, 'Leaving');
    const [item] = await items(reader);
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      // Everything here is rolled back.
      await client.query('create role inbox_probe nologin bypassrls');
      await client.query('grant usage on schema core to inbox_probe');
      await client.query('grant select, update, delete on all tables in schema core to inbox_probe');
      await client.query('revoke all on core.notification_items from inbox_probe');
      await client.query('set local role inbox_probe');
      await client.query('delete from core."user" where id = $1', [reader.userId]);
      await client.query('reset role');
      const left = await client.query('select id from core.notification_items where id = $1', [item!.id]);
      expect(left.rowCount).toBe(0);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });

  it('gives the guard role only the Projects rows of its own organization', async () => {
    const reader = await org.member('member');
    await tell(reader, 'Guarded');
    const [item] = await items(reader);
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      // The guard scripts make this role after the migrations. Everything here is rolled back.
      await client.query(
        "do $$ begin if not exists (select from pg_roles where rolname = 'pm_app') then create role pm_app nologin nosuperuser nobypassrls noinherit; end if; end $$",
      );
      const migration = readFileSync(resolve(process.cwd(), 'drizzle/0021_core_notifications.sql'), 'utf8');
      await client.query(migration.split('--> statement-breakpoint')[0]!);
      await client.query('grant usage on schema core to pm_app');
      await client.query('set local role pm_app');
      const seen = async (orgId: string) => {
        await client.query("select set_config('pm.org_id', $1, true)", [orgId]);
        return (await client.query('select id from core.notification_items where id = $1', [item!.id]))
          .rowCount;
      };
      expect(await seen(randomUUID())).toBe(0);
      expect(await seen('')).toBe(0);
      expect(await seen(org.orgId)).toBe(1);
      await expect(
        client.query(
          "insert into core.notification_items(org_id,user_id,app,kind) values($1,$2,'ledger','x')",
          [org.orgId, reader.userId],
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });
});
