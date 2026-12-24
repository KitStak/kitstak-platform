import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MODULES } from '@kitstak/entitlements/modules';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_APPS,
  NotificationInputError,
  addNotifications,
  changeNotificationsRead,
  settledNotifications,
  restoreNotifications,
  markNotificationsUnread,
  hasReadNotifications,
  countNotificationsByKind,
  archiveNotifications,
  archiveRepeatedNotifications,
  countUnreadNotifications,
  isInternalPath,
  listNotifications,
  markNotificationsRead,
  purgeReadNotifications,
  removeAppNotifications,
  removeLinkedNotifications,
  type NotificationExecutor,
} from '../src';

vi.setConfig({ testTimeout: 60_000 });

const migration = readFileSync(
  new URL('../../../db/drizzle/0066_notifications.sql', import.meta.url),
  'utf8',
);

describe('the notification contract', () => {
  it('names exactly the licensable apps, in code and in the table', () => {
    expect([...NOTIFICATION_APPS]).toEqual([...MODULES]);
    const list = /app text NOT NULL CHECK \(app IN \(([^)]+)\)\)/.exec(migration)?.[1];
    expect(list?.split(',').map((name) => name.trim().replaceAll("'", ''))).toEqual([...MODULES]);
  });

  it('keeps the table closed: row level security on, nothing for PUBLIC, no policy that lets a role in', () => {
    expect(migration).toContain('ALTER TABLE core.notification_items ENABLE ROW LEVEL SECURITY');
    expect(migration).toContain('REVOKE ALL ON core.notification_items FROM PUBLIC');
    // The only policy is the restrictive organization lock, which can narrow access and never widen it.
    const policies = migration.match(/CREATE POLICY [^;]+;/g) ?? [];
    expect(policies).toHaveLength(1);
    expect(policies[0]).toContain('notification_items_org ON core.notification_items AS RESTRICTIVE');
    expect(migration).not.toMatch(/GRANT /);
  });

  it('accepts only a path inside the app as a link', () => {
    for (const path of ['/', '/me', '/time-off?id=1#top']) expect(isInternalPath(path)).toBe(true);
    for (const path of [
      '',
      'me',
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      '/a\nb',
      `/${'a'.repeat(2000)}`,
    ])
      expect(isInternalPath(path)).toBe(false);
  });

  it('refuses a scope or an input it would never store, before any statement runs', async () => {
    const never: NotificationExecutor = {
      execute: () => {
        throw new Error('a statement ran');
      },
    };
    const org = randomUUID();
    const user = randomUUID();
    const bad = (run: () => Promise<unknown>) => expect(run()).rejects.toBeInstanceOf(NotificationInputError);
    await bad(() => listNotifications(never, { orgId: "x' or 1=1", userId: user, app: 'crew' }));
    await bad(() => listNotifications(never, { orgId: org, userId: 'me', app: 'crew' }));
    await bad(() => countUnreadNotifications(never, { orgId: org, userId: user, app: 'portal' as 'crew' }));
    await bad(() => markNotificationsRead(never, { orgId: org, userId: '', app: 'crew' }));
    await bad(() => archiveNotifications(never, { orgId: '', userId: user, app: 'crew' }, [randomUUID()]));
    await bad(() => purgeReadNotifications(never, { orgId: org, app: 'crew' }, new Date('nope')));
    const add = (input: Record<string, unknown>) =>
      bad(() =>
        addNotifications(never, { orgId: org, app: 'crew' }, [{ userId: user, kind: 'k', ...input }]),
      );
    await add({ userId: 'someone' });
    await add({ kind: '' });
    await add({ kind: 'k'.repeat(121) });
    await add({ url: 'https://evil.example/' });
    await add({ url: '//evil.example' });
    await add({ params: [] });
    await add({ subject: '' });
    await add({ actorId: 'nobody' });
    await add({ params: { note: 'a\u0000b' } });
    await add({ subject: 'a\u0000b' });
    // Nothing to do is not a statement either.
    expect(await addNotifications(never, { orgId: org, app: 'crew' }, [])).toBe(0);
    expect(await markNotificationsRead(never, { orgId: org, userId: user, app: 'crew' }, ['not-an-id'])).toBe(
      0,
    );
    expect(await archiveNotifications(never, { orgId: org, userId: user, app: 'crew' }, [])).toBe(0);
    expect(await listNotifications(never, { orgId: org, userId: user, app: 'crew' }, { kinds: [] })).toEqual(
      [],
    );
  });
});

const withDb = !!process.env.DATABASE_URL || !!process.env.REQUIRE_DB || !!process.env.CI;

describe.skipIf(!withDb)('core.notification_items', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const db = drizzle(pool);
  afterAll(() => pool.end());

  /** Two organizations and two people, rolled back when the test ends. */
  async function world<T>(
    run: (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      ids: { orgA: string; orgB: string; ann: string; bob: string },
    ) => Promise<T>,
  ): Promise<void> {
    const ids = { orgA: randomUUID(), orgB: randomUUID(), ann: randomUUID(), bob: randomUUID() };
    await db
      .transaction(async (tx) => {
        for (const org of [ids.orgA, ids.orgB])
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Notices',${org},now())`,
          );
        for (const user of [ids.ann, ids.bob])
          await tx.execute(
            sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at) values(${user},'Reader',${user + '@example.test'},true,now(),now())`,
          );
        await run(tx, ids);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  }
  class Rollback extends Error {}

  it('adds, lists newest first, counts, marks read and puts away for one reader', () =>
    world(async (tx, { orgA, ann }) => {
      const me = { orgId: orgA, userId: ann, app: 'crew' } as const;
      expect(
        await addNotifications(tx, me, [
          { userId: ann, kind: 'time_off_asked', params: { name: 'Sam' }, url: '/time-off' },
        ]),
      ).toBe(1);
      await tx.execute(
        sql`update core.notification_items set created_at = now() - interval '1 hour' where org_id = ${orgA}`,
      );
      await addNotifications(tx, me, [{ userId: ann, kind: 'schedule_published', actorId: ann }]);
      const list = await listNotifications(tx, me);
      expect(list.map((row) => row.kind)).toEqual(['schedule_published', 'time_off_asked']);
      expect(list[1]).toMatchObject({
        params: { name: 'Sam' },
        url: '/time-off',
        subject: null,
        readAt: null,
      });
      expect(list[0]).toMatchObject({ params: {}, url: null, actorId: ann });
      expect(list[0]!.createdAt).toBeInstanceOf(Date);
      expect(await listNotifications(tx, me, { limit: 1 })).toHaveLength(1);
      expect(await listNotifications(tx, me, { kinds: ['time_off_asked'] })).toHaveLength(1);
      expect(await countUnreadNotifications(tx, me)).toBe(2);

      expect(await markNotificationsRead(tx, me, [list[1]!.id, 'not-an-id'])).toBe(1);
      expect(await markNotificationsRead(tx, me, [list[1]!.id])).toBe(0);
      expect(await countUnreadNotifications(tx, me)).toBe(1);
      expect((await listNotifications(tx, me, { unreadOnly: true })).map((row) => row.id)).toEqual([
        list[0]!.id,
      ]);

      expect(await archiveNotifications(tx, me, [list[0]!.id])).toBe(1);
      expect(await archiveNotifications(tx, me, [list[0]!.id])).toBe(0);
      expect(await countUnreadNotifications(tx, me)).toBe(0);
      expect((await listNotifications(tx, me)).map((row) => row.id)).toEqual([list[1]!.id]);
      expect(await markNotificationsRead(tx, me)).toBe(0);
    }));

  it('pages through notifications made at the same moment without losing one', () =>
    world(async (tx, { orgA, ann }) => {
      const me = { orgId: orgA, userId: ann, app: 'projects' } as const;
      const ids = Array.from({ length: 5 }, () => randomUUID());
      await addNotifications(
        tx,
        me,
        ids.map((id) => ({ id, userId: ann, kind: 'mention' })),
      );
      const seen: string[] = [];
      let [last] = await listNotifications(tx, me, { limit: 1 });
      while (last && seen.length < 10) {
        seen.push(last.id);
        [last] = await listNotifications(tx, me, { limit: 1, before: last });
      }
      expect(seen).toEqual(ids.toSorted().toReversed());
    }));

  it('serves an app that keeps its own record of each notification', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      const me = { orgId: orgA, userId: ann, app: 'projects' } as const;
      const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID(), hidden: randomUUID() };
      const others = { bob: randomUUID(), crew: randomUUID(), orgB: randomUUID() };
      await addNotifications(tx, me, [
        { id: ids.a, userId: ann, kind: 'mention' },
        { id: ids.b, userId: ann, kind: 'mention' },
        { id: ids.c, userId: ann, kind: 'assigned' },
        { id: ids.hidden, userId: ann, kind: 'assigned' },
        { id: others.bob, userId: bob, kind: 'mention' },
      ]);
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ id: others.crew, userId: ann, kind: 'x' }]);
      await addNotifications(tx, { ...me, orgId: orgB }, [{ id: others.orgB, userId: ann, kind: 'mention' }]);
      const ago = (id: string, minutes: number) =>
        tx.execute(sql`update core.notification_items
          set created_at = now() - make_interval(mins => ${minutes}) where id = ${id}::uuid`);
      await ago(ids.b, 1);
      await ago(ids.c, 2);
      // The app's own rule about what this reader may open. It also names rows of others on purpose.
      const allowed = [ids.a, ids.b, ids.c, ...Object.values(others)];
      const within = sql`(select value::uuid from jsonb_array_elements_text(${JSON.stringify(allowed)}::jsonb))`;
      const listed = async (options = {}) =>
        (await listNotifications(tx, me, { within, ...options })).map((row) => row.id);

      expect(await listed()).toEqual([ids.a, ids.b, ids.c]);
      const [first] = await listNotifications(tx, me, { within, limit: 1 });
      expect(await listed({ before: first })).toEqual([ids.b, ids.c]);
      // A row that is gone, or that is not this reader's, counts by the time the caller kept.
      for (const id of [randomUUID(), others.bob])
        expect(await listed({ before: { id, createdAt: new Date(Date.now() - 90_000) } })).toEqual([ids.c]);
      await expect(listed({ before: { id: 'x', createdAt: new Date() } })).rejects.toThrow('before.id');
      expect(await countUnreadNotifications(tx, me, { within })).toBe(3);
      expect(await hasReadNotifications(tx, me)).toBe(false);

      const every = [...allowed, ids.hidden];
      expect(
        await markNotificationsRead(tx, me, [ids.a, ids.hidden, ...Object.values(others)], { within }),
      ).toBe(1);
      expect(await hasReadNotifications(tx, me)).toBe(true);
      expect(await archiveNotifications(tx, me, [ids.b, ids.hidden], { within, keepUnread: true })).toBe(1);
      expect(await settledNotifications(tx, me, every)).toEqual(new Set([ids.a, ids.b]));
      expect(await listed({ archived: true })).toEqual([ids.b]);
      expect(await countNotificationsByKind(tx, me, { within })).toEqual([
        { kind: 'assigned', listed: 1, unread: 1, archived: 0 },
        { kind: 'mention', listed: 1, unread: 0, archived: 1 },
      ]);
      // Reading all of the list leaves what is put away as it was.
      expect(await markNotificationsRead(tx, me, undefined, { within, listedOnly: true })).toBe(1);
      expect(await restoreNotifications(tx, me, every, { within })).toBe(1);
      expect(await listed({ unreadOnly: true })).toEqual([ids.b]);
      expect(await markNotificationsUnread(tx, me, every, { within })).toBe(2);
      expect(await listed({ unreadOnly: true })).toEqual([ids.a, ids.b, ids.c]);
      // The ids that changed, for an Undo: only those whose state was the other one.
      expect(await changeNotificationsRead(tx, me, true, { ids: [ids.a], within })).toEqual([ids.a]);
      expect((await changeNotificationsRead(tx, me, true, { within })).toSorted()).toEqual(
        [ids.b, ids.c].toSorted(),
      );
      expect(await changeNotificationsRead(tx, me, true, { ids: [], within })).toEqual([]);
      expect(await changeNotificationsRead(tx, me, false, { ids: every, within })).toHaveLength(3);

      // Nothing of another reader, app or organization changed.
      const untouched = await tx.execute(sql`select count(*)::int as n from core.notification_items
        where read_at is null and archived_at is null and updated_at = created_at
          and id in ${sql`(select value::uuid from jsonb_array_elements_text(${JSON.stringify(Object.values(others))}::jsonb))`}`);
      expect(untouched.rows[0]?.n).toBe(3);
      await expect(addNotifications(tx, me, [{ id: 'x', userId: ann, kind: 'k' }])).rejects.toBeInstanceOf(
        NotificationInputError,
      );
    }));

  it('stores text with half an emoji, as a cut can leave it, the way a text column does', () =>
    world(async (tx, { orgA, ann }) => {
      const me = { orgId: orgA, userId: ann, app: 'pulse' } as const;
      const half = 'Done \u{1F600}'.slice(0, 6);
      await addNotifications(tx, me, [
        { userId: ann, kind: 'comment', subject: half, params: { title: half, deep: { list: [half, 1] } } },
      ]);
      const [row] = await listNotifications(tx, me);
      expect(row?.params).toEqual({ title: 'Done \uFFFD', deep: { list: ['Done \uFFFD', 1] } });
      expect(row?.subject).toBe('Done \uFFFD');
    }));

  it('replaces the older notification about the same subject, for that reader only', () =>
    world(async (tx, { orgA, ann, bob }) => {
      const owner = { orgId: orgA, app: 'crew' } as const;
      await addNotifications(tx, owner, [
        { userId: ann, kind: 'time_off_asked', subject: 'time_off:1' },
        { userId: bob, kind: 'time_off_asked', subject: 'time_off:1' },
        { userId: ann, kind: 'time_off_asked', subject: 'time_off:2' },
      ]);
      await addNotifications(tx, owner, [{ userId: ann, kind: 'time_off_approved', subject: 'time_off:1' }]);
      const mine = await listNotifications(tx, { ...owner, userId: ann });
      expect(mine.map((row) => `${row.kind} ${row.subject}`).sort()).toEqual([
        'time_off_approved time_off:1',
        'time_off_asked time_off:2',
      ]);
      expect(await listNotifications(tx, { ...owner, userId: bob })).toHaveLength(1);
      // The same subject in another app is another thing.
      await addNotifications(tx, { orgId: orgA, app: 'ledger' }, [
        { userId: ann, kind: 'bill.approved', subject: 'time_off:2' },
      ]);
      expect(await listNotifications(tx, { ...owner, userId: ann })).toHaveLength(2);
    }));

  it('puts away older copies with the very same words, for one reader in one app', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      const same = {
        kind: 'week_approved',
        params: { week: '2026-11-15', hours: '40.00' },
        url: '/time/export',
      };
      const crew = { orgId: orgA, app: 'crew' } as const;
      await addNotifications(tx, crew, [{ userId: ann, ...same }]);
      await tx.execute(
        sql`update core.notification_items set created_at = now() - interval '1 hour' where org_id = ${orgA}`,
      );
      await addNotifications(tx, crew, [
        { userId: ann, ...same },
        { userId: ann, ...same, params: { ...same.params, hours: '38.00' } },
        { userId: ann, ...same, url: '/time' },
        { userId: ann, ...same, subject: 'week:1' },
        { userId: bob, ...same },
      ]);
      await addNotifications(tx, { orgId: orgA, app: 'ledger' }, [{ userId: ann, ...same }]);
      await addNotifications(tx, { orgId: orgB, app: 'crew' }, [{ userId: ann, ...same }]);
      const me = { ...crew, userId: ann };
      expect(await listNotifications(tx, me)).toHaveLength(5);
      expect(await archiveRepeatedNotifications(tx, me)).toBe(1);
      expect(await archiveRepeatedNotifications(tx, me)).toBe(0);
      expect(await listNotifications(tx, me)).toHaveLength(4);
      // Nobody else's list changed.
      expect(await listNotifications(tx, { ...crew, userId: bob })).toHaveLength(1);
      expect(await listNotifications(tx, { orgId: orgA, app: 'ledger', userId: ann })).toHaveLength(1);
      expect(await listNotifications(tx, { orgId: orgB, app: 'crew', userId: ann })).toHaveLength(1);
    }));

  it('adds only the last of several inputs about one subject for one reader', () =>
    world(async (tx, { orgA, ann, bob }) => {
      const owner = { orgId: orgA, app: 'crew' } as const;
      expect(
        await addNotifications(tx, owner, [
          { userId: ann, kind: 'time_off_asked', subject: 'time_off:1' },
          { userId: bob, kind: 'time_off_asked', subject: 'time_off:1' },
          { userId: ann, kind: 'no_subject' },
          { userId: ann, kind: 'time_off_changed', subject: 'time_off:1' },
          { userId: ann, kind: 'no_subject' },
          { userId: ann, kind: 'text', params: { note: 'C:\\u0000 is six characters, not a NUL' } },
        ]),
      ).toBe(5);
      const mine = await listNotifications(tx, { ...owner, userId: ann });
      expect(mine.map((row) => row.kind).sort()).toEqual([
        'no_subject',
        'no_subject',
        'text',
        'time_off_changed',
      ]);
      expect((await listNotifications(tx, { ...owner, userId: bob })).map((row) => row.kind)).toEqual([
        'time_off_asked',
      ]);
    }));

  it('adds a call of any size, and keeps one per subject across its statements', () =>
    world(async (tx, { orgA, ann, bob }) => {
      const owner = { orgId: orgA, app: 'crew' } as const;
      await addNotifications(tx, owner, [{ userId: ann, kind: 'old', subject: 'shift:1' }]);
      const many = Array.from({ length: 1201 }, (_, at) => ({
        userId: at % 2 === 0 ? ann : bob,
        kind: 'shift_changed',
        params: { at },
        // The first and the last input are about the same subject, 1,200 inputs apart.
        subject: at === 0 || at === 1200 ? 'shift:1' : null,
      }));
      expect(await addNotifications(tx, owner, many)).toBe(1200);
      const listed = await tx.execute(sql`
        select user_id, params from core.notification_items
         where org_id = ${orgA}::uuid and app = 'crew' and subject = 'shift:1' and archived_at is null`);
      expect(listed.rows.map((row) => (row.params as { at?: number }).at)).toEqual([1200]);
      expect(await countUnreadNotifications(tx, { ...owner, userId: bob })).toBe(600);
      // One bad input anywhere refuses the whole call before a statement runs.
      await expect(
        addNotifications(tx, owner, [...many, { userId: ann, kind: 'text', params: { note: 'a\u0000b' } }]),
      ).rejects.toBeInstanceOf(NotificationInputError);
      expect(await countUnreadNotifications(tx, { ...owner, userId: bob })).toBe(600);
    }));

  it('makes two transactions adding the same subject take turns, so one stays listed', async () => {
    const org = randomUUID();
    const user = randomUUID();
    const owner = { orgId: org, app: 'crew' } as const;
    await db.execute(
      sql`insert into core.organization(id,name,slug,created_at) values(${org},'Notices',${org},now())`,
    );
    await db.execute(
      sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at) values(${user},'Reader',${user + '@example.test'},true,now(),now())`,
    );
    try {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let firstIn!: () => void;
      const firstAdded = new Promise<void>((resolve) => (firstIn = resolve));
      const first = db.transaction(async (tx) => {
        await addNotifications(tx, owner, [{ userId: user, kind: 'first', subject: 'week:1' }]);
        firstIn();
        await held;
      });
      await firstAdded;
      let secondDone = false;
      const second = db
        .transaction((tx) =>
          addNotifications(tx, owner, [{ userId: user, kind: 'second', subject: 'week:1' }]),
        )
        .then(() => (secondDone = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(secondDone).toBe(false);
      release();
      await Promise.all([first, second]);
      expect((await listNotifications(db, { ...owner, userId: user })).map((row) => row.kind)).toEqual([
        'second',
      ]);
    } finally {
      await db.execute(sql`delete from core.organization where id = ${org}`);
      await db.execute(sql`delete from core."user" where id = ${user}`);
    }
  });

  it('never crosses an organization, a reader or an app', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ userId: ann, kind: 'a_crew_ann' }]);
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ userId: bob, kind: 'a_crew_bob' }]);
      await addNotifications(tx, { orgId: orgA, app: 'ledger' }, [{ userId: ann, kind: 'a_ledger_ann' }]);
      await addNotifications(tx, { orgId: orgB, app: 'crew' }, [{ userId: ann, kind: 'b_crew_ann' }]);
      const mine = { orgId: orgA, userId: ann, app: 'crew' } as const;
      const [own] = await listNotifications(tx, mine);
      expect((await listNotifications(tx, mine)).map((row) => row.kind)).toEqual(['a_crew_ann']);
      expect(await countUnreadNotifications(tx, mine)).toBe(1);

      const others = [
        { orgId: orgA, userId: bob, app: 'crew' },
        { orgId: orgA, userId: ann, app: 'ledger' },
        { orgId: orgB, userId: ann, app: 'crew' },
      ] as const;
      for (const other of others) {
        // Knowing the id of someone else's row changes nothing.
        expect(await markNotificationsRead(tx, other, [own!.id])).toBe(0);
        expect(await archiveNotifications(tx, other, [own!.id])).toBe(0);
        expect((await listNotifications(tx, other)).map((row) => row.id)).not.toContain(own!.id);
      }
      // Marking everything read in one scope leaves the three others unread.
      expect(await markNotificationsRead(tx, mine)).toBe(1);
      for (const other of others) expect(await countUnreadNotifications(tx, other)).toBe(1);
      // A purge takes one app in one organization.
      await tx.execute(
        sql`update core.notification_items set read_at = now() - interval '1 day' where user_id in (${ann}, ${bob})`,
      );
      expect(await purgeReadNotifications(tx, { orgId: orgA, app: 'crew' }, new Date())).toBe(2);
      const left = await tx.execute(
        sql`select org_id, app from core.notification_items where user_id in (${ann}, ${bob}) order by app`,
      );
      expect(left.rows).toEqual([
        { org_id: orgB, app: 'crew' },
        { org_id: orgA, app: 'ledger' },
      ]);
    }));

  it('purges what was read long ago and keeps the unread and the recently read', () =>
    world(async (tx, { orgA, ann }) => {
      const me = { orgId: orgA, userId: ann, app: 'pulse' } as const;
      await addNotifications(tx, me, [
        { userId: ann, kind: 'read_long_ago' },
        { userId: ann, kind: 'read_today' },
        { userId: ann, kind: 'old_unread' },
      ]);
      await tx.execute(
        sql`update core.notification_items set created_at = now() - interval '200 days',
              read_at = case kind when 'read_long_ago' then now() - interval '100 days' when 'read_today' then now() end
            where org_id = ${orgA}`,
      );
      expect(await purgeReadNotifications(tx, me, new Date(Date.now() - 90 * 86_400_000))).toBe(1);
      expect((await listNotifications(tx, me)).map((row) => row.kind).sort()).toEqual([
        'old_unread',
        'read_today',
      ]);
    }));

  it('removes every notification of one app in one organization and nothing else', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      await addNotifications(tx, { orgId: orgA, app: 'ledger' }, [
        { userId: ann, kind: 'unread' },
        { userId: ann, kind: 'read' },
      ]);
      await markNotificationsRead(tx, { orgId: orgA, userId: ann, app: 'ledger' });
      await addNotifications(tx, { orgId: orgA, app: 'ledger' }, [{ userId: ann, kind: 'unread' }]);
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ userId: ann, kind: 'k' }]);
      await addNotifications(tx, { orgId: orgB, app: 'ledger' }, [{ userId: bob, kind: 'k' }]);
      expect(await removeAppNotifications(tx, { orgId: orgA, app: 'ledger' })).toBe(3);
      const left = await tx.execute(
        sql`select org_id, app from core.notification_items where org_id in (${orgA}, ${orgB}) order by app`,
      );
      expect(left.rows).toEqual([
        { org_id: orgA, app: 'crew' },
        { org_id: orgB, app: 'ledger' },
      ]);
    }));

  it('removes the notifications about given records, for one app in one organization', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      const [alert, other] = [randomUUID(), randomUUID()];
      const pulse = { orgId: orgA, app: 'pulse' } as const;
      await addNotifications(tx, pulse, [
        { userId: ann, kind: 'a', params: { _alertId: alert } },
        { userId: bob, kind: 'a', params: { _alertId: alert } },
        { userId: ann, kind: 'b', params: { _alertId: other } },
        { userId: ann, kind: 'c' },
      ]);
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [
        { userId: ann, kind: 'a', params: { _alertId: alert } },
      ]);
      await addNotifications(tx, { orgId: orgB, app: 'pulse' }, [
        { userId: ann, kind: 'a', params: { _alertId: alert } },
      ]);
      expect(await removeLinkedNotifications(tx, pulse, '_alertId', [alert, 'not-an-id'])).toBe(2);
      expect(await removeLinkedNotifications(tx, pulse, '_alertId', [])).toBe(0);
      const left = await tx.execute(sql`select app, kind from core.notification_items
        where org_id in (${orgA}::uuid, ${orgB}::uuid) order by app, kind`);
      expect(left.rows.map((row) => `${row.app}:${row.kind}`)).toEqual([
        'crew:a',
        'pulse:a',
        'pulse:b',
        'pulse:c',
      ]);
      await expect(removeLinkedNotifications(tx, pulse, "x' or 1=1", [alert])).rejects.toBeInstanceOf(
        NotificationInputError,
      );
    }));

  it('holds the same rules in the table as in code', () =>
    world(async (tx, { orgA, ann }) => {
      const insert = (column: string, value: string) =>
        tx.transaction((inner) =>
          inner.execute(
            sql`insert into core.notification_items(org_id,user_id,app,kind,${sql.raw(column)}) values(${orgA},${ann},'crew','k',${sql.raw(value)})`,
          ),
        );
      await expect(insert('url', `'//evil.example'`)).rejects.toThrow();
      await expect(insert('url', `'/\\evil.example'`)).rejects.toThrow();
      await expect(insert('url', `'https://evil.example'`)).rejects.toThrow();
      await expect(insert('url', `E'/\\t/evil.example'`)).rejects.toThrow();
      await expect(insert('params', `'[]'::jsonb`)).rejects.toThrow();
      await expect(insert('subject', `''`)).rejects.toThrow();
      await expect(insert('url', `'/'`)).resolves.toBeDefined();
      await expect(insert('url', `'/me'`)).resolves.toBeDefined();
      await expect(
        tx.transaction((inner) =>
          inner.execute(
            sql`insert into core.notification_items(org_id,user_id,app,kind) values(${orgA},${ann},'portal','k')`,
          ),
        ),
      ).rejects.toThrow();
    }));

  it('goes with its organization and its reader', () =>
    world(async (tx, { orgA, orgB, ann, bob }) => {
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ userId: ann, kind: 'k', actorId: bob }]);
      await addNotifications(tx, { orgId: orgB, app: 'crew' }, [{ userId: ann, kind: 'k' }]);
      await addNotifications(tx, { orgId: orgB, app: 'crew' }, [{ userId: bob, kind: 'k' }]);
      await tx.execute(sql`delete from core."user" where id = ${bob}`);
      expect((await listNotifications(tx, { orgId: orgA, userId: ann, app: 'crew' }))[0]).toMatchObject({
        actorId: null,
      });
      await tx.execute(sql`delete from core.organization where id = ${orgB}`);
      const left = await tx.execute(
        sql`select org_id from core.notification_items where user_id in (${ann}, ${bob})`,
      );
      expect(left.rows).toEqual([{ org_id: orgA }]);
    }));

  it('keeps a role inside its organization even under a policy that forgets the organization', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      await addNotifications(tx, { orgId: orgA, app: 'crew' }, [{ userId: ann, kind: 'k' }]);
      await addNotifications(tx, { orgId: orgB, app: 'crew' }, [{ userId: ann, kind: 'k' }]);
      await tx.execute(sql`grant usage on schema core to crew_app`);
      await tx.execute(sql`grant select, insert, update, delete on core.notification_items to crew_app`);
      await tx.execute(
        sql`create policy test_forgets_org on core.notification_items for all to crew_app using (true) with check (true)`,
      );
      await tx.execute(sql`select set_config('crew.org_id', ${orgA}, true)`);
      await tx.execute(sql`set local role crew_app`);
      const seen = await tx.execute(sql`select distinct org_id from core.notification_items`);
      expect(seen.rows).toEqual([{ org_id: orgA }]);
      const gone = await tx.execute(sql`delete from core.notification_items where org_id = ${orgB}`);
      expect(gone.rowCount).toBe(0);
      await expect(
        tx.transaction((inner) =>
          inner.execute(
            sql`insert into core.notification_items(org_id, user_id, app, kind) values (${orgB}, ${ann}, 'crew', 'k')`,
          ),
        ),
      ).rejects.toThrow();
      await tx.execute(sql`reset role`);
    }));

  it('gives a guarded app role nothing until its own runner grants it', () =>
    world(async (tx, { orgA, ann }) => {
      await addNotifications(tx, { orgId: orgA, app: 'pulse' }, [{ userId: ann, kind: 'k' }]);
      const [role] = (await tx.execute(sql`select 1 from pg_roles where rolname = 'pulse_app'`)).rows;
      expect(role).toBeDefined();
      const granted = (
        await tx.execute(
          sql`select has_table_privilege('pulse_app', 'core.notification_items', 'select') as yes`,
        )
      ).rows[0] as { yes: boolean };
      if (granted.yes) return; // Pulse has moved onto the service; its own tests cover the policy.
      await tx.execute(
        sql`select set_config('pulse.org_id', ${orgA}, true), set_config('core.org_id', ${orgA}, true)`,
      );
      await tx.execute(sql`set local role pulse_app`);
      await expect(
        tx.transaction((inner) => listNotifications(inner, { orgId: orgA, userId: ann, app: 'pulse' })),
      ).rejects.toThrow();
      await tx.execute(sql`reset role`);
    }));
});
