/**
 * Pulse notifications on the shared notification service (CORE-17, migration 0038), against the
 * real database. Proves:
 *   - an alert tells its readers through core.notification_items as Pulse rows, with the alert in
 *     the DTO, the words made for the reader, the bell counting the unread and a muted kind skipped;
 *   - read and put away work for the reader only;
 *   - pulse_app reaches only Pulse rows of the active workspace;
 *   - what an earlier release still writes to pulse.notifications is copied forward, with its
 *     alert, job, read and put away marks;
 *   - the rows that existed are copied once, keeping their ids, and the copy is safe to run again;
 *   - the daily sweep removes only what was read more than 90 days ago;
 *   - "Delete all Pulse data" removes the workspace's Pulse notifications and nothing else.
 * Throwaway orgs; the org cascade removes them at the end.
 */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { dbGuardOn, dbGuardRefusals, withOrg } from '@/server/db/scope';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { seedMinimal } from '@/server/db/seed/minimal';
import type { DomainContext } from './_shared';
import { runCleanup } from './cron';
import {
  archiveNotifications,
  clearSampleData,
  countUnreadNotifications,
  getBadges,
  listNotifications,
  markNotificationsRead,
  purgeAllData,
  raiseAlert,
} from './test-exports';

const ready = await databaseReady();

describe.skipIf(!ready)('Pulse notifications in core.notification_items', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let admin: DomainContext;
  let outsider: DomainContext;
  let alertId: string;

  const stored = (where = '') =>
    org.query(
      `select id, app, user_id, kind, url, subject, params, read_at, archived_at
         from core.notification_items where org_id = $1 ${where} order by created_at, id`,
      [org.orgId],
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-notes-core');
    other = await createTestOrg('pulse-notes-other');
    owner = await org.member('owner', 'Note Owner');
    admin = await org.member('admin', 'Note Admin');
    outsider = await other.member('owner', 'Other Org Owner');
    await seedMinimal(owner);
    await seedMinimal(outsider);
    // Start from an empty bell: the seed raises alerts of its own.
    await org.query(`delete from core.notification_items where org_id in ($1, $2)`, [org.orgId, other.orgId]);
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('tells the readers of an alert through the shared table, worded for the reader', async () => {
    const raised = await withOrg(org.orgId, () =>
      raiseAlert(db, owner, {
        kind: 'import_failed',
        entityType: 'import',
        entityId: 'batch-1',
        params: { fileName: 'hours.csv' },
        url: '/imports/batch-1',
      }),
    );
    alertId = raised!;
    const rows = await stored();
    expect(rows.map((row) => row.user_id).sort()).toEqual([owner.userId, admin.userId].sort());
    for (const row of rows)
      expect(row).toMatchObject({
        app: 'pulse',
        kind: 'alert:import_failed',
        url: '/imports/batch-1',
        subject: null,
        params: { fileName: 'hours.csv', _alertId: alertId },
        read_at: null,
        archived_at: null,
      });
    expect(await org.query('select 1 from pulse.notifications where org_id = $1', [org.orgId])).toEqual([]);

    const mine = await listNotifications(owner, {});
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      kind: 'alert:import_failed',
      title: 'An import did not finish',
      body: 'hours.csv could not be brought in. Open it to see why.',
      url: '/imports/batch-1',
      alertId,
      jobId: null,
      readAt: null,
    });
    expect(await countUnreadNotifications(owner)).toBe(1);
    expect((await getBadges(owner)).unreadNotifications).toBe(1);
    expect(await listNotifications(outsider, {})).toEqual([]);
  });

  it('skips a reader who turned that kind off', async () => {
    await org.query(
      `insert into pulse.user_prefs(org_id, user_id, prefs) values ($1, $2, '{"notify":{"sync_failed":false}}'::jsonb)
       on conflict (org_id, user_id) do update set prefs = excluded.prefs`,
      [org.orgId, admin.userId],
    );
    await withOrg(org.orgId, () =>
      raiseAlert(db, owner, {
        kind: 'sync_failed',
        entityType: 'sync',
        entityId: 'wms',
        params: { source: 'the WMS' },
      }),
    );
    const told = await stored(`and kind = 'alert:sync_failed'`);
    expect(told.map((row) => row.user_id)).toEqual([owner.userId]);
  });

  it('marks read and puts away for the reader only', async () => {
    const [first] = await listNotifications(admin, {});
    expect(await markNotificationsRead(admin, ['not-an-id'])).toBe(0);
    expect(await markNotificationsRead(outsider, [first!.id])).toBe(0);
    expect(await markNotificationsRead(admin, [first!.id])).toBe(1);
    expect(await countUnreadNotifications(admin)).toBe(0);
    expect(await countUnreadNotifications(owner)).toBe(2);
    expect(await archiveNotifications(owner, [first!.id])).toBe(0);
    expect(await archiveNotifications(admin, [first!.id])).toBe(1);
    expect(await listNotifications(admin, {})).toEqual([]);
    expect(await markNotificationsRead(owner)).toBe(2);
    expect(await listNotifications(owner, { unreadOnly: true })).toEqual([]);
    expect(await listNotifications(owner, {})).toHaveLength(2);
  });

  it.skipIf(!dbGuardOn())('lets pulse_app reach only Pulse rows of the active workspace', async () => {
    await org.query(
      `insert into core.notification_items(org_id, user_id, app, kind) values ($1, $2, 'crew', 'k')`,
      [org.orgId, owner.userId],
    );
    await org.query(
      `insert into core.notification_items(org_id, user_id, app, kind) values ($1, $2, 'pulse', 'k')`,
      [other.orgId, outsider.userId],
    );
    const seen = await withOrg(org.orgId, () =>
      db.execute<{ app: string; org_id: string }>(sql`select app, org_id from core.notification_items`),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row).toEqual({ app: 'pulse', org_id: org.orgId });
    const write = (app: string, orgId: string, userId: string) =>
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into core.notification_items(org_id, user_id, app, kind) values (${orgId}, ${userId}, ${app}, 'k')`,
        ),
      );
    await expect(write('crew', org.orgId, owner.userId)).rejects.toThrow();
    await expect(write('pulse', other.orgId, outsider.userId)).rejects.toThrow();
    dbGuardRefusals(true);
    const gone = await withOrg(org.orgId, () =>
      db.execute(
        sql`delete from core.notification_items where app <> 'pulse' or org_id <> ${org.orgId} returning id`,
      ),
    );
    expect(gone.rows).toEqual([]);
    expect(
      await org.query(
        "select count(*)::int as n from core.notification_items where (app = 'crew' and org_id = $1) or org_id = $2",
        [org.orgId, other.orgId],
      ),
    ).toEqual([{ n: 2 }]);
  });

  it('copies forward what an earlier release still writes to pulse.notifications', async () => {
    const made = await withOrg(org.orgId, () =>
      db.execute<{ id: string }>(
        sql`insert into pulse.notifications (org_id, user_id, kind, params, url, alert_id)
            values (${org.orgId}::uuid, ${admin.userId}::uuid, 'alert:import_failed', ${JSON.stringify({ fileName: 'old.csv' })}::jsonb, '/imports/old', ${alertId}::uuid)
            returning id`,
      ),
    );
    const id = made.rows[0]!.id;
    const copied = async () =>
      (
        await org.query(
          `select app, kind, url, params, read_at is not null as read, archived_at is not null as away
             from core.notification_items where id = $1`,
          [id],
        )
      )[0];
    expect(await copied()).toEqual({
      app: 'pulse',
      kind: 'alert:import_failed',
      url: '/imports/old',
      params: { fileName: 'old.csv', _alertId: alertId },
      read: false,
      away: false,
    });
    expect((await listNotifications(admin, {})).find((row) => row.id === id)).toMatchObject({ alertId });
    // The earlier release puts it away in its own table; the copy follows.
    await withOrg(org.orgId, () =>
      db.execute(
        sql`update pulse.notifications set read_at = now(), archived_at = now(), updated_at = now() where org_id = ${org.orgId}::uuid and id = ${id}::uuid`,
      ),
    );
    expect(await copied()).toMatchObject({ read: true, away: true });
    // The earlier release deletes it (sample data cleared, the alert removed); the copy goes too.
    await withOrg(org.orgId, () =>
      db.execute(sql`delete from pulse.notifications where org_id = ${org.orgId}::uuid and id = ${id}::uuid`),
    );
    expect(await copied()).toBeUndefined();
  });

  it('copies the rows that existed once, keeps their ids, and is safe to run again', async () => {
    const backfill = readFileSync(
      new URL('../../../drizzle/0038_core_notifications.sql', import.meta.url),
      'utf8',
    )
      .split('--> statement-breakpoint')
      .at(-1)!;
    expect(backfill).toContain('ON CONFLICT (id) DO NOTHING');
    // A row from before the trigger existed: written with the trigger off, so only the backfill can copy it.
    const [old] = await org.query<{ id: string }>(
      `with off as (select set_config('session_replication_role', 'replica', true))
       insert into pulse.notifications(org_id, user_id, kind, params, url, alert_id, read_at, archived_at, created_at)
       select $1, $2, 'alert:sync_failed', '{"source":"CRM"}'::jsonb, '/alerts', $3, now() - interval '1 day', now() - interval '1 day', now() - interval '2 days' from off
       returning id`,
      [org.orgId, owner.userId, alertId],
    );
    expect(await org.query('select 1 from core.notification_items where id = $1', [old!.id])).toEqual([]);
    const total = async () =>
      (
        await org.query<{ n: number }>(
          "select count(*)::int as n from core.notification_items where app = 'pulse'",
        )
      )[0]!.n;
    const before = await total();
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    const [copy] = await org.query(
      `select c.kind, c.subject, c.url, c.params, c.read_at = n.read_at as same_read,
              c.archived_at = n.archived_at as same_away, c.created_at = n.created_at as same_made
         from core.notification_items c join pulse.notifications n on n.id = c.id where c.id = $1`,
      [old!.id],
    );
    expect(copy).toEqual({
      kind: 'alert:sync_failed',
      subject: null,
      url: '/alerts',
      params: { source: 'CRM', _alertId: alertId },
      same_read: true,
      same_away: true,
      same_made: true,
    });
    expect(
      await org.query(
        'select n.id from pulse.notifications n where not exists (select 1 from core.notification_items c where c.id = n.id)',
      ),
    ).toEqual([]);
  });

  it('sweeps only what was read more than 90 days ago, and no other app', async () => {
    const [mine] = await listNotifications(owner, {});
    await org.query(`update core.notification_items set read_at = now() - interval '91 days' where id = $1`, [
      mine!.id,
    ]);
    await org.query(
      `update core.notification_items set read_at = now() - interval '91 days' where org_id = $1 and app = 'crew'`,
      [org.orgId],
    );
    const before = await stored(`and app = 'pulse'`);
    await runCleanup();
    const after = await stored(`and app = 'pulse'`);
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id).filter((id) => id !== mine!.id));
    expect(await stored(`and app = 'crew'`)).toHaveLength(dbGuardOn() ? 1 : 0);
  });

  it('removes the notifications about sample jobs and their alerts with the sample data', async () => {
    const dangling = () =>
      org.query(
        `select n.id from core.notification_items n
          where n.org_id = $1 and n.app = 'pulse'
            and ((n.params ? '_jobId' and not exists (select 1 from pulse.jobs j where j.id::text = n.params->>'_jobId'))
              or (n.params ? '_alertId' and not exists (select 1 from pulse.alerts a where a.id::text = n.params->>'_alertId')))`,
        [org.orgId],
      );
    // One notification about a sample job, one about an alert of a sample job, one about neither.
    const [alert] = await org.query<{ id: string; job: string }>(
      `select a.id, a.entity_id as job from pulse.alerts a join pulse.jobs j on j.id::text = a.entity_id
        where a.org_id = $1 and a.entity_type = 'job' and j.is_sample limit 1`,
      [org.orgId],
    );
    expect(alert).toBeDefined();
    for (const params of [{ _jobId: alert!.job }, { _alertId: alert!.id }, {}])
      await org.query(
        `insert into core.notification_items(org_id, user_id, app, kind, params) values ($1, $2, 'pulse', 'alert:job_losing', $3::jsonb)`,
        [org.orgId, owner.userId, JSON.stringify(params)],
      );
    const before = (await stored(`and app = 'pulse'`)).length;
    await clearSampleData(owner);
    expect(await dangling()).toEqual([]);
    expect((await stored(`and app = 'pulse'`)).length).toBe(before - 2);
  });

  it('removes the Pulse notifications with "Delete all Pulse data", and nothing else', async () => {
    expect((await stored(`and app = 'pulse'`)).length).toBeGreaterThan(0);
    const elsewhere = async () =>
      (
        await org.query<{ n: number }>(
          `select count(*)::int as n from core.notification_items where org_id <> $1 or app <> 'pulse'`,
          [org.orgId],
        )
      )[0]!.n;
    const kept = await elsewhere();
    await purgeAllData(owner, org.slug);
    expect(await stored(`and app = 'pulse'`)).toEqual([]);
    expect(await elsewhere()).toBe(kept);
  });
});
