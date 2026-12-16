import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { db } from '@/server/db';
import { notifications } from '@/server/db/schema';
import { createGoal, linkGoalProject } from './goals';
import { visibleMailIds } from './notification-visibility';
import {
  archiveNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  unreadCount,
} from './notifications';
import { listFavorites, listRecents, recordVisit, setFavorite } from './prefs';
import { createProject } from './projects';
import { createTask } from './tasks';
import { createDashboard } from './views';

const test = it.skipIf(!(await databaseReady()));
test('filters inbox payloads, pagination, mutations, counts and queued mail after Projects scope changes', async () => {
  const org = await createTestOrg('inbox-visibility');
  try {
    const owner = await org.member('owner');
    const reader = await org.member('member');
    const a = await createProject(owner, { name: 'Visible', key: 'ONE', visibility: 'org' });
    const b = await createProject(owner, { name: 'Hidden', key: 'TWO', visibility: 'org' });
    const here = await createTask(owner, { projectId: a.id, title: 'Visible' });
    const there = await createTask(owner, { projectId: b.id, title: 'Hidden' });
    const goal = await createGoal(owner, { name: 'Secret', progressMode: 'manual' });
    await linkGoalProject(owner, goal.id, b.id, true);
    const scoped = {
      ...reader,
      orgRole: 'guest' as const,
      assignments: [
        { app: 'projects', role: 'projects.member', permissions: [], scopes: { project: [a.id] } },
      ] as const,
    };
    const recipient = { orgId: org.orgId, userId: reader.userId, kind: 'mention' as const };
    const secret = { ...recipient, title: 'Secret', url: '/p/TWO', body: 'Hidden body' };
    const rows = await db
      .insert(notifications)
      .values([
        { ...recipient, title: 'Visible', projectId: a.id, taskId: here.id, createdAt: new Date(0) },
        { ...secret, projectId: b.id },
        { ...secret, taskId: there.id },
        { ...secret, projectId: a.id, taskId: there.id },
        { ...secret, projectId: b.id, taskId: here.id },
        { ...secret, url: '/goals?goal=' + goal.id },
        { ...secret, projectId: b.id, archivedAt: new Date() },
        { ...secret, userId: owner.userId, projectId: a.id },
      ])
      .returning({ id: notifications.id });
    const ids = rows.map((row) => row.id);
    const visible = ids[0]!;
    expect(await unreadCount(reader)).toBe(6);
    expect(await unreadCount(scoped)).toBe(1);
    const page = await listNotifications(scoped, { limit: 1 });
    expect(page).toMatchObject({
      items: [{ id: visible, title: 'Visible' }],
      nextCursor: null,
      unread: 1,
      counts: { all: 1, mentions: 1, unread: 1, archived: 0 },
    });
    for (const filter of ['archived', 'unread', 'mentions'] as const) {
      const filtered = await listNotifications(scoped, { filter });
      expect(filtered.items.map((i) => i.id)).toEqual(filter === 'archived' ? [] : [visible]);
      expect(JSON.stringify(filtered)).not.toMatch(/Secret|Hidden body|TWO/);
    }
    await markNotificationsRead(scoped, ids.slice(1));
    await archiveNotifications(scoped, ids.slice(1));
    expect(await markAllNotificationsRead(scoped)).toBe(1);
    expect(await unreadCount(reader)).toBe(5);
    expect(await unreadCount(scoped)).toBe(0);
    expect((await listNotifications({ ...reader, assignments: [] })).items).toEqual([]);
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'projects','projects.member',$3)",
      [org.orgId, reader.userId, { project: [a.id] }],
    );
    const queue = () => visibleMailIds(db, org.orgId, reader.userId, 'member', ids);
    expect(await queue()).toEqual(new Set([visible]));
    await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='projects'", [
      org.orgId,
      reader.userId,
    ]);
    expect(await queue()).toEqual(new Set());
  } finally {
    vi.unstubAllEnvs();
    await org.destroy();
  }
});

test('filters recent tasks, projects, dashboards, goals and favorites before applying the limit', async () => {
  const org = await createTestOrg('recent-visibility');
  try {
    const owner = await org.member('owner');
    const reader = await org.member('member');
    const a = await createProject(owner, { name: 'Visible', key: 'ONE', visibility: 'org' });
    const b = await createProject(owner, { name: 'Hidden', key: 'TWO', visibility: 'private' });
    const here = await createTask(owner, { projectId: a.id, title: 'Visible' });
    const there = await createTask(owner, { projectId: b.id, title: 'Hidden' });
    const goal = await createGoal(owner, { name: 'Secret', progressMode: 'manual' });
    await linkGoalProject(owner, goal.id, b.id, true);
    const dashboard = await createDashboard(owner, { name: 'Secret', projectId: b.id });
    for (const [type, id] of [
      ['project', a.id],
      ['task', here.id],
      ['project', b.id],
      ['task', there.id],
      ['goal', goal.id],
      ['dashboard', dashboard.id],
    ] as const) {
      await recordVisit(reader, type, id);
      if (type !== 'task') await setFavorite(reader, type, id, true);
    }
    expect((await listRecents(reader, 'task', 1)).map((r) => r.entityId)).toEqual([here.id]);
    expect((await listRecents(reader, 'project', 1)).map((r) => r.entityId)).toEqual([a.id]);
    expect((await listRecents(reader)).map((r) => r.entityId).sort()).toEqual([here.id, a.id].sort());
    expect((await listFavorites(reader)).map((r) => r.entityId)).toEqual([a.id]);
    expect(await listRecents({ ...reader, assignments: [] })).toEqual([]);
    expect(await listFavorites({ ...reader, assignments: [] })).toEqual([]);
  } finally {
    await org.destroy();
  }
});
