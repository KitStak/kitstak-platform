/**
 * The CRM inbox (bell and notifications panel): what a person sees, counts, reads, deletes and gets
 * by email. Against the dev Postgres with isolated throwaway orgs.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

describe.skipIf(!available)('the CRM inbox (integration)', async () => {
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem } = await import('../items');
  const { getMe } = await import('../org');
  const { countUnread, deleteNotification, listNotifications, markNotifications, notify } =
    await import('../notifications');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let elsewhere: TestOrg;
  let boardId: string;
  let itemId: string;
  const readers = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9'];
  const all = { limit: 50, filter: 'all' } as const;

  beforeAll(async () => {
    fixture = await createTestOrgs([
      {
        key: 'inbox',
        users: { owner: 'owner', ...Object.fromEntries(readers.map((key) => [key, 'member' as const])) },
      },
      { key: 'elsewhere', users: { owner: 'owner' } },
    ]);
    org = fixture.orgs.inbox as TestOrg;
    elsewhere = fixture.orgs.elsewhere as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    const board = await createBoard(owner, {
      workspaceId: workspace.id,
      name: 'Deals',
      templateId: 'crm-deals',
      privacy: 'main',
      withSampleData: false,
    });
    boardId = board.id;
    const payload = await getBoardPayload(owner, boardId, { limit: 5 });
    itemId = (await createItem(owner, boardId, { groupId: payload.groups[0]!.id, name: 'Harbor deal' })).id;
  });
  afterAll(async () => {
    await fixture?.cleanup();
  });

  const tell = async (key: string, preview: string, extra: object = {}) =>
    notify(await ctxFor(org, 'owner'), {
      kind: 'mention',
      recipients: [org.users[key]!.id],
      boardId,
      itemId,
      payload: { preview },
      ...extra,
    });
  const previews = async (key: string, query: object = {}) =>
    (await listNotifications(await ctxFor(org, key), { ...all, ...query })).items.map(
      (entry) => entry.payload.preview,
    );

  it('lists what was sent, newest first, with its words, actor and record', async () => {
    const reader = await ctxFor(org, 'r1');
    expect(await tell('r1', 'First')).toEqual([org.users.r1!.id]);
    await tell('r1', 'Second', { kind: 'assigned' });
    const page = await listNotifications(reader, all);
    expect(page).toMatchObject({ unreadCount: 2, nextCursor: null });
    expect(page.items.map((entry) => entry.payload)).toEqual([{ preview: 'Second' }, { preview: 'First' }]);
    expect(page.items[0]).toMatchObject({
      kind: 'assigned',
      actor: { id: org.users.owner!.id, name: 'owner inbox', title: null },
      boardId,
      boardName: 'Deals',
      itemId,
      itemName: 'Harbor deal',
      updateId: null,
      readAt: null,
    });
    expect(await previews('r1', { filter: 'mentions' })).toEqual(['First']);
    expect(await previews('r1', { filter: 'assigned' })).toEqual(['Second']);
    expect(await previews('r1', { q: 'harbor' })).toEqual(['Second', 'First']);
    expect(await previews('r1', { q: 'firs' })).toEqual(['First']);
    expect((await getMe(db, org.users.r1!.id)).unreadNotifications).toBe(2);
  });

  it('tells only members, never the actor, and keeps the words of an automation', async () => {
    const owner = await ctxFor(org, 'owner');
    const people = [org.users.owner!.id, org.users.r2!.id, elsewhere.users.owner!.id];
    expect(
      await notify(owner, { kind: 'automation', recipients: people, payload: { message: 'Hi' } }),
    ).toEqual([org.users.r2!.id]);
    expect((await listNotifications(await ctxFor(org, 'r2'), all)).items).toMatchObject([
      { kind: 'automation', payload: { message: 'Hi' }, boardId: null, boardName: null, itemId: null },
    ]);
  });

  it('marks read and unread, and says exactly which ones changed', async () => {
    const reader = await ctxFor(org, 'r4');
    for (const preview of ['A', 'B', 'C']) await tell('r4', preview);
    const ids = (await listNotifications(reader, all)).items.map((entry) => entry.id);
    expect(await markNotifications(reader, { ids: [ids[0]!], read: true })).toEqual({
      updated: 1,
      unreadCount: 2,
      ids: [ids[0]],
    });
    expect(await previews('r4', { filter: 'unread' })).toEqual(['B', 'A']);
    const rest = await markNotifications(reader, { all: true, read: true });
    expect(rest.ids.toSorted()).toEqual([ids[1]!, ids[2]!].toSorted());
    expect(rest.unreadCount).toBe(0);
    expect((await markNotifications(reader, { ids: rest.ids, read: false })).unreadCount).toBe(2);
    expect((await listNotifications(reader, all)).items.map((entry) => Boolean(entry.readAt))).toEqual([
      true,
      false,
      false,
    ]);
    expect((await markNotifications(reader, { all: true, read: true, q: 'nothing here' })).ids).toEqual([]);
    expect((await markNotifications(reader, { all: true, read: true, boardId })).updated).toBe(2);
  });

  it('changes nothing in another person list or from another organization', async () => {
    await tell('r5', 'Mine');
    const [mine] = (await listNotifications(await ctxFor(org, 'r5'), all)).items;
    for (const stranger of [await ctxFor(org, 'r6'), await ctxFor(elsewhere, 'owner')]) {
      expect((await markNotifications(stranger, { ids: [mine!.id], read: true })).ids).toEqual([]);
      await expect(deleteNotification(stranger, mine!.id)).rejects.toThrow();
      expect((await listNotifications(stranger, all)).items).toEqual([]);
    }
    expect(await countUnread(await ctxFor(org, 'r5'))).toBe(1);
  });

  it('drops a notice for good when it is deleted or its item is', async () => {
    const owner = await ctxFor(org, 'owner');
    const reader = await ctxFor(org, 'r7');
    const payload = await getBoardPayload(owner, boardId, { limit: 5 });
    const gone = await createItem(owner, boardId, { groupId: payload.groups[0]!.id, name: 'Gone' });
    await tell('r7', 'Kept');
    await tell('r7', 'About the item', { itemId: gone.id });
    await tell('r7', 'Deleted');
    const [last] = (await listNotifications(reader, all)).items;
    expect(await deleteNotification(reader, last!.id)).toEqual({ id: last!.id, unreadCount: 2 });
    await db.execute(sql`delete from crm.items where id = ${gone.id}::uuid`);
    expect(await previews('r7')).toEqual(['Kept']);
    expect(await countUnread(reader)).toBe(1);
  });
});
