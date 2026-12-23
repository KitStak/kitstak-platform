/**
 * In app notices against the local database (round 2 review: "31 new notices, 4 copies of the same
 * ask, 2 identical reopen notices"). Proves:
 *   - a newer notice about the same thing (its subject) takes the place of the older one for that reader;
 *   - a time off ask leaves every other supervisor's list once one of them decides it;
 *   - older rows with the very same words (from before subjects) show once;
 *   - nobody sees another reader's notices.
 * Runs with the database guard on. Skipped when no database answers.
 */
import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { notifications } from '@/server/db/schema';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { addNotices, listMyNotices, noticeSubject, unreadNoticeCount } from './notices';
import { createPerson } from './people';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { decideTimeOff, requestTimeOff } from './time-off';
import { listTimeOffTypes, saveTimeOffType } from './time-off-balances';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Crew notices: one per subject, gone once decided', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let first: DomainContext;
  let second: DomainContext;
  let site: string;
  let personId: string;
  let typeId: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-notices');
    owner = await org.member('owner', 'Notice Owner');
    first = await org.member('member', 'Notice Supervisor One');
    second = await org.member('member', 'Notice Supervisor Two');
    site = (await ensureSetup(owner.orgId, { timezone: 'America/Chicago' })).defaultSite.id;
    await setMemberRole(owner, { userId: first.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: second.userId, role: 'supervisor', siteIds: [site] });
    personId = (
      await createPerson(owner, { number: '6601', firstName: 'Nadia', lastName: 'Okoro', homeSiteId: site })
    ).id;
    const types = await listTimeOffTypes(owner);
    typeId =
      types.find((type) => type.code === 'PTO')?.id ??
      (await saveTimeOffType(owner, { code: 'PTO', name: 'Paid time off', paid: true, usesBalance: false }))
        .id;
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('keeps one notice per subject for a reader', async () => {
    const subject = noticeSubject('week', site, '2026-11-22');
    const reopen = (reason: string) => ({
      userId: first.userId,
      kind: 'week_reopened' as const,
      params: { siteName: 'Main', weekStart: '2026-11-22', name: 'Pat', reason },
      url: '/time',
      subject,
    });
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [reopen('a missed meal break to fix.')]));
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [reopen('a missed meal break to fix.')]));
    const mine = (await listMyNotices(first)).items.filter((item) => item.kind === 'week_reopened');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.body).not.toContain('..');
    expect((await listMyNotices(second)).items.some((item) => item.kind === 'week_reopened')).toBe(false);
  });

  it('shows an older notice with the very same words once', async () => {
    const legacy = {
      userId: second.userId,
      kind: 'week_approved' as const,
      params: { siteName: 'Main', weekStart: '2026-11-15', name: 'Pat', hours: '40.00', people: 1 },
      url: '/time/export',
    };
    await withOrg(owner.orgId, () => addNotices(db, owner.orgId, [legacy, legacy]));
    const approved = (await listMyNotices(second)).items.filter((item) => item.kind === 'week_approved');
    expect(approved).toHaveLength(1);
  });

  it('takes a time off ask off every list once one supervisor decides it', async () => {
    const day = addDays(new Date().toISOString().slice(0, 10), 20);
    const asked = await requestTimeOff(owner, {
      personId,
      typeId,
      startDate: day,
      endDate: day,
      reason: 'Doctor visit',
    });
    expect(asked.status).toBe('pending');
    const askedOf = async (ctx: DomainContext) =>
      (await listMyNotices(ctx)).items.filter((item) => item.kind === 'time_off_asked');
    expect(await askedOf(first)).toHaveLength(1);
    expect(await askedOf(second)).toHaveLength(1);
    const before = await unreadNoticeCount(second);
    await decideTimeOff(first, { requestId: asked.id, approve: true });
    expect(await askedOf(first)).toHaveLength(0);
    expect(await askedOf(second)).toHaveLength(0);
    expect(await unreadNoticeCount(second)).toBe(before - 1);
  });
});

/**
 * The move to the shared service (migration 0021): what crew_app may touch in core.notification_items,
 * the copy of the rows that existed, and the copy forward of what an earlier release still writes.
 */
describe.skipIf(!ready)('Crew notices in core.notification_items', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let reader: DomainContext;
  let outsider: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('crew-notices-core');
    other = await createTestOrg('crew-notices-other');
    reader = await org.member('owner', 'Core Notice Reader');
    outsider = await other.member('owner', 'Other Org Reader');
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('stores a notice as a Crew row of the organization, with its subject', async () => {
    await withOrg(org.orgId, () =>
      addNotices(db, org.orgId, [
        {
          userId: reader.userId,
          kind: 'week_approved',
          params: { siteName: 'Main', weekStart: '2026-11-08', name: 'Pat', hours: '40.00', people: 1 },
          url: '/time/export',
          subject: noticeSubject('week', 'site', '2026-11-08'),
        },
      ]),
    );
    const stored = await org.query(
      'select app, subject, url, read_at, archived_at from core.notification_items where org_id = $1 and user_id = $2',
      [org.orgId, reader.userId],
    );
    expect(stored).toEqual([
      { app: 'crew', subject: 'week:site:2026-11-08', url: '/time/export', read_at: null, archived_at: null },
    ]);
    expect(await org.query('select 1 from crew.notifications where org_id = $1', [org.orgId])).toEqual([]);
  });

  it('lets crew_app reach only Crew rows of the active organization', async () => {
    // A Ledger row for the same reader in the same organization, and a Crew row in another organization.
    await org.query(
      "insert into core.notification_items(org_id, user_id, app, kind) values ($1, $2, 'ledger', 'bill.approved')",
      [org.orgId, reader.userId],
    );
    await withOrg(other.orgId, () =>
      addNotices(db, other.orgId, [
        { userId: outsider.userId, kind: 'week_approved', params: {}, url: '/time' },
      ]),
    );
    const seen = await withOrg(org.orgId, () =>
      db.execute<{ app: string; org_id: string }>(sql`select app, org_id from core.notification_items`),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row).toEqual({ app: 'crew', org_id: org.orgId });
    // Writing a row for another app or another organization is refused by the policy.
    const write = (app: string, orgId: string, userId: string) =>
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into core.notification_items(org_id, user_id, app, kind) values (${orgId}, ${userId}, ${app}, 'k')`,
        ),
      );
    await expect(write('ledger', org.orgId, reader.userId)).rejects.toThrow();
    await expect(write('crew', other.orgId, outsider.userId)).rejects.toThrow();
    // Changing or deleting someone else's row touches nothing.
    const changed = await withOrg(org.orgId, () =>
      db.execute(
        sql`update core.notification_items set read_at = now() where app <> 'crew' or org_id <> ${org.orgId} returning id`,
      ),
    );
    expect(changed.rows).toEqual([]);
    await expect(
      withOrg(org.orgId, () =>
        db.execute(sql`delete from core.notification_items where org_id = ${org.orgId}`),
      ),
    ).rejects.toThrow();
    // Exactly the three writes above were refused, and each by the policy.
    const refused = dbGuardRefusals(true);
    expect(refused).toHaveLength(3);
    expect(refused.slice(0, 2).join()).toContain('row-level security');
    expect(refused[2]).toContain('permission denied');
    // The service under the guard: the other organization's reader is not this organization's reader.
    expect((await listMyNotices(outsider)).items).toHaveLength(1);
    expect((await listMyNotices(reader)).items.every((item) => item.kind === 'week_approved')).toBe(true);
  });

  it('copies forward what an earlier release still writes to crew.notifications', async () => {
    const [made] = await withOrg(org.orgId, () =>
      db
        .insert(notifications)
        .values({
          orgId: org.orgId,
          userId: reader.userId,
          kind: 'time_off_approved',
          params: { name: 'Pat', subject: 'time_off:legacy' },
          url: '/me',
        })
        .returning({ id: notifications.id }),
    );
    const copied = async () =>
      (
        await org.query<{
          kind: string;
          subject: string | null;
          url: string | null;
          read: boolean;
          away: boolean;
        }>(
          'select kind, subject, url, read_at is not null as read, archived_at is not null as away from core.notification_items where id = $1',
          [made!.id],
        )
      )[0];
    expect(await copied()).toEqual({
      kind: 'time_off_approved',
      subject: 'time_off:legacy',
      url: '/me',
      read: false,
      away: false,
    });
    expect((await listMyNotices(reader)).items.some((item) => item.id === made!.id)).toBe(true);
    // The earlier release marks it read and puts it away in its own table; the copy follows.
    await withOrg(org.orgId, () =>
      db
        .update(notifications)
        .set({ readAt: new Date(), archivedAt: new Date(), updatedAt: new Date() })
        .where(eq(notifications.id, made!.id)),
    );
    expect(await copied()).toMatchObject({ read: true, away: true });
  });

  it('copies the rows that existed once, keeps their ids, and is safe to run again', async () => {
    const backfill = readFileSync(
      new URL('../../../drizzle/0021_core_notifications.sql', import.meta.url),
      'utf8',
    )
      .split('--> statement-breakpoint')
      .at(-1)!;
    expect(backfill).toContain('ON CONFLICT (id) DO NOTHING');
    // A row from before the trigger existed: written with the trigger off, so only the backfill can copy it.
    const [old] = await org.query<{ id: string }>(
      `with off as (select set_config('session_replication_role', 'replica', true))
       insert into crew.notifications(org_id, user_id, kind, params, url, read_at, created_at)
       select $1, $2, 'called_out', '{"name":"Sam","subject":"called_out:1"}'::jsonb, '/today', now() - interval '1 day', now() - interval '2 days' from off
       returning id`,
      [org.orgId, reader.userId],
    );
    expect(await org.query('select 1 from core.notification_items where id = $1', [old!.id])).toEqual([]);
    const total = async () =>
      (
        await org.query<{ n: number }>(
          "select count(*)::int as n from core.notification_items where app = 'crew'",
        )
      )[0]!.n;
    const before = await total();
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    const [copy] = await org.query(
      `select c.kind, c.subject, c.url, c.params, c.read_at = n.read_at as same_read, c.created_at = n.created_at as same_made
         from core.notification_items c join crew.notifications n on n.id = c.id where c.id = $1`,
      [old!.id],
    );
    expect(copy).toEqual({
      kind: 'called_out',
      subject: 'called_out:1',
      url: '/today',
      params: { name: 'Sam', subject: 'called_out:1' },
      same_read: true,
      same_made: true,
    });
    // Every Crew row of the old table is in the core table.
    expect(
      await org.query(
        'select n.id from crew.notifications n where not exists (select 1 from core.notification_items c where c.id = n.id)',
      ),
    ).toEqual([]);
  });
});
