/**
 * The CRM inbox (bell and notifications panel): what a person sees, counts, reads, deletes and gets
 * by email. Against the dev Postgres with isolated throwaway orgs.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hasReadNotifications, settledNotifications } from '@kitstak/notifications';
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
  const readers = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10'];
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

  it('pages without losing notices that were made at the same moment', async () => {
    const owner = await ctxFor(org, 'owner');
    await db.transaction(async (tx) => {
      for (const preview of ['One', 'Two', 'Three', 'Four', 'Five'])
        await notify(
          { ...owner, db: tx },
          { kind: 'mention', recipients: [org.users.r3!.id], payload: { preview } },
        );
    });
    const reader = await ctxFor(org, 'r3');
    const seen: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await listNotifications(reader, { limit: 2, filter: 'all', cursor });
      seen.push(...page.items.map((entry) => entry.payload.preview));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && seen.length < 20);
    expect(seen.toSorted()).toEqual(['Five', 'Four', 'One', 'Three', 'Two']);
  });

  it('goes on from the same place when the last notice of a page was deleted', async () => {
    const reader = await ctxFor(org, 'r10');
    for (const preview of ['One', 'Two', 'Three', 'Four']) {
      await tell('r10', preview);
      await new Promise((done) => setTimeout(done, 5));
    }
    const first = await listNotifications(reader, { limit: 2, filter: 'all' });
    expect(first.items.map((entry) => entry.payload.preview)).toEqual(['Four', 'Three']);
    await deleteNotification(reader, first.items[1]!.id);
    const next = await listNotifications(reader, {
      limit: 2,
      filter: 'all',
      cursor: first.nextCursor ?? undefined,
    });
    expect(next.items.map((entry) => entry.payload.preview)).toEqual(['Two', 'One']);
    expect(next.nextCursor).toBeNull();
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

  type Item = { id: string; app: string; kind: string; params: Record<string, unknown>; read: boolean };
  const itemsOf = async (key: string) =>
    (
      await db.execute<Item>(sql`
        select id, app, kind, params, read_at is not null as read from core.notification_items
         where user_id = ${org.users[key]!.id}::uuid order by created_at, id`)
    ).rows;
  const direct = async (key: string, preview: string) => {
    const id = randomUUID();
    await db.execute(sql`
      insert into crm.notifications (id, org_id, user_id, kind, board_id, item_id, payload)
      values (${id}::uuid, ${org.orgId}::uuid, ${org.users[key]!.id}::uuid, 'mention', ${boardId}::uuid,
              ${itemId}::uuid, ${JSON.stringify({ preview })}::jsonb)`);
    return id;
  };
  /** A connection of its own whose work is always rolled back. */
  const rolledBack = async (work: (client: import('pg').Client) => Promise<void>) => {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      await work(client);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  };

  it('keeps one row in the service for each notice, also for one the earlier release writes', async () => {
    await tell('r8', 'New release');
    const id = await direct('r8', 'Earlier release');
    const kept = await itemsOf('r8');
    expect(kept.map((entry) => entry.params)).toEqual([
      { preview: 'New release' },
      { preview: 'Earlier release' },
    ]);
    expect(kept[1]).toMatchObject({ id, app: 'crm', kind: 'mention', read: false });
    expect(await previews('r8')).toEqual(['Earlier release', 'New release']);
    // Read and unread in the earlier release carry over; its email progress leaves the inbox alone.
    await db.execute(sql`update crm.notifications set read_at = now() where id = ${id}::uuid`);
    expect((await itemsOf('r8')).map((entry) => entry.read)).toEqual([false, true]);
    await db.execute(sql`update crm.notifications set read_at = null where id = ${id}::uuid`);
    expect((await itemsOf('r8')).map((entry) => entry.read)).toEqual([false, false]);
    await markNotifications(await ctxFor(org, 'r8'), { ids: [id], read: true });
    await db.execute(sql`update crm.notifications set email_handled_at = now() where id = ${id}::uuid`);
    expect((await itemsOf('r8')).map((entry) => entry.read)).toEqual([false, true]);
  });

  it('tells the email job what was read in the inbox', async () => {
    const reader = await ctxFor(org, 'r9');
    const scope = { orgId: org.orgId, app: 'crm', userId: reader.userId } as const;
    await tell('r9', 'Read');
    await tell('r9', 'New');
    expect(await hasReadNotifications(db, scope)).toBe(false);
    const [fresh, read] = (await listNotifications(reader, all)).items;
    await markNotifications(reader, { ids: [read!.id], read: true });
    expect(await hasReadNotifications(db, scope)).toBe(true);
    expect(await settledNotifications(db, scope, [fresh!.id, read!.id])).toEqual(new Set([read!.id]));
  });

  it('copies the rows that exist once, with their ids and read state', async () => {
    await tell('r6', 'Before the move');
    const id = await direct('r6', 'Read before the move');
    await db.execute(sql`update crm.notifications set read_at = now() where id = ${id}::uuid`);
    const before = await itemsOf('r6');
    const core = readFileSync(
      resolve(process.cwd(), '../../packages/db/drizzle/0072_crm_notifications.sql'),
      'utf8',
    );
    const crm = readFileSync(resolve(process.cwd(), 'drizzle/0014_core_notifications.sql'), 'utf8')
      .split('--> statement-breakpoint')
      .at(-1)!;
    await rolledBack(async (client) => {
      const copied = async (backfill: string) => {
        await client.query('delete from core.notification_items where user_id = $1', [org.users.r6!.id]);
        await client.query(backfill);
        await client.query(backfill);
        const found = await client.query(
          'select id, app, kind, params, read_at is not null as read from core.notification_items where user_id = $1 order by created_at, id',
          [org.users.r6!.id],
        );
        return found.rows;
      };
      expect(await copied(crm)).toEqual(before);
      expect(await copied(core)).toEqual(before);
      // Before CRM 0014 ran the core migration leaves the copy to it, so no later row is missed.
      await client.query('drop trigger notifications_copy_forward on crm.notifications');
      expect(await copied(core)).toEqual([]);
    });
  });

  it('lets the earlier release go on while the core table is not there yet', async () => {
    await rolledBack(async (client) => {
      // The CRM runner goes before the core runner.
      await client.query('alter table core.notification_items rename to notification_items_gone');
      const made = await client.query(
        "insert into crm.notifications (org_id, user_id, kind) values ($1, $2, 'mention') returning id",
        [org.orgId, org.users.r1!.id],
      );
      const { id } = made.rows[0] as { id: string };
      expect(
        (await client.query('update crm.notifications set read_at = now() where id = $1', [id])).rowCount,
      ).toBe(1);
      expect((await client.query('delete from crm.notifications where id = $1', [id])).rowCount).toBe(1);
    });
  });

  it('lets a login with no right to the service delete a person, with their notices', async () => {
    await tell('r5', 'Leaving');
    await rolledBack(async (client) => {
      await client.query('create role crm_inbox_probe nologin bypassrls');
      await client.query('grant usage on schema core to crm_inbox_probe');
      await client.query('grant select, update, delete on all tables in schema core to crm_inbox_probe');
      await client.query('revoke all on core.notification_items from crm_inbox_probe');
      await client.query('set local role crm_inbox_probe');
      await client.query('delete from core."user" where id = $1', [org.users.r5!.id]);
      await client.query('reset role');
      const left = await client.query('select id from core.notification_items where user_id = $1', [
        org.users.r5!.id,
      ]);
      expect(left.rowCount).toBe(0);
    });
  });

  it('gives the guard role only the CRM rows of its own organization', async () => {
    await tell('r2', 'Guarded');
    const [item] = await itemsOf('r2');
    await rolledBack(async (client) => {
      // The guard scripts make this role after the migrations.
      await client.query(
        "do $$ begin if not exists (select from pg_roles where rolname = 'crm_app') then create role crm_app nologin nosuperuser nobypassrls noinherit; end if; end $$",
      );
      const migration = readFileSync(resolve(process.cwd(), 'drizzle/0014_core_notifications.sql'), 'utf8');
      await client.query(migration.split('--> statement-breakpoint')[0]!);
      await client.query('grant usage on schema core to crm_app');
      await client.query('set local role crm_app');
      const seen = async (orgId: string) => {
        await client.query("select set_config('crm.org_id', $1, true)", [orgId]);
        return (await client.query('select id from core.notification_items where id = $1', [item!.id]))
          .rowCount;
      };
      expect(await seen(elsewhere.orgId)).toBe(0);
      expect(await seen('')).toBe(0);
      expect(await seen(org.orgId)).toBe(1);
      await expect(
        client.query(
          "insert into core.notification_items(org_id,user_id,app,kind) values($1,$2,'projects','x')",
          [org.orgId, org.users.r2!.id],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  });
});
