/**
 * Ledger notifications on the shared notification service (CORE-17, migration 0032), against the
 * real database as the plain role with the guard on. Proves:
 *   - a notification is kept as a Ledger row of the workspace in core.notification_items, worded per
 *     reader, counted while unread and read once the reader opens the list;
 *   - ledger_app reaches only Ledger rows of the active workspace;
 *   - what an earlier release still writes to ledger.notifications is copied forward;
 *   - the rows that existed are copied once, keeping their ids, and the copy is safe to run again;
 *   - the daily sweep removes only what was read more than 90 days ago;
 *   - removing a workspace's Ledger rows removes its Ledger notifications and nothing else.
 * Throwaway orgs; the org cascade removes them at the end.
 */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { runCleanup } from './cron';
import { listNotifications, markNotificationsRead, notifyPeople } from './notifications';
import { purgeLedgerRows } from './purge';
import { ensureLedgerSetup } from './setup';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Ledger notifications in core.notification_items', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let reader: DomainContext;
  let second: DomainContext;
  let outsider: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('ledger-notes-core');
    other = await createTestOrg('ledger-notes-other');
    reader = await org.member('owner', 'Note Reader');
    second = await org.member('admin', 'Second Reader');
    outsider = await other.member('owner', 'Other Org Reader');
    await ensureLedgerSetup(reader.orgId);
    await ensureLedgerSetup(outsider.orgId);
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('keeps a notification as a Ledger row, worded per reader, unread until the list is read', async () => {
    await withOrg(org.orgId, () =>
      notifyPeople(
        db,
        org.orgId,
        [reader.userId, second.userId, reader.userId, null],
        'writeoff.waiting',
        { number: 'INV-1001', amountCents: '12500' },
        '/invoices/INV-1001',
      ),
    );
    const stored = await org.query(
      'select app, user_id, kind, url, subject, read_at from core.notification_items where org_id = $1 order by user_id',
      [org.orgId],
    );
    expect(stored).toHaveLength(2);
    for (const row of stored)
      expect(row).toMatchObject({
        app: 'ledger',
        kind: 'writeoff.waiting',
        url: '/invoices/INV-1001',
        subject: null,
        read_at: null,
      });
    expect(await org.query('select 1 from ledger.notifications where org_id = $1', [org.orgId])).toEqual([]);

    const withMoney = await listNotifications(reader, true);
    expect(withMoney.unread).toBe(1);
    expect(withMoney.rows).toHaveLength(1);
    expect(withMoney.rows[0]).toMatchObject({ url: '/invoices/INV-1001', unread: true });
    expect(withMoney.rows[0]!.text).toBe('A write off for $125.00 on INV-1001 is waiting for your approval.');
    expect((await listNotifications(reader, false)).rows[0]!.text).toBe(
      'A write off on INV-1001 is waiting for your approval.',
    );

    await markNotificationsRead(reader);
    expect(await listNotifications(reader, true)).toMatchObject({ unread: 0, rows: [{ unread: false }] });
    // Reading is per reader.
    expect((await listNotifications(second, true)).unread).toBe(1);
    expect(await listNotifications(outsider, true)).toEqual({ rows: [], unread: 0 });
  });

  it('lets ledger_app reach only Ledger rows of the active workspace', async () => {
    // A Crew row for the same reader in the same workspace, and a Ledger row in another workspace.
    await org.query(
      "insert into core.notification_items(org_id, user_id, app, kind) values ($1, $2, 'crew', 'week_approved')",
      [org.orgId, reader.userId],
    );
    await withOrg(other.orgId, () =>
      notifyPeople(db, other.orgId, [outsider.userId], 'bill.approved', {}, '/bills'),
    );
    const seen = await withOrg(org.orgId, () =>
      db.execute<{ app: string; org_id: string }>(sql`select app, org_id from core.notification_items`),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row).toEqual({ app: 'ledger', org_id: org.orgId });
    // Writing a row for another app or another workspace is refused by the policy.
    const write = (app: string, orgId: string, userId: string) =>
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into core.notification_items(org_id, user_id, app, kind) values (${orgId}, ${userId}, ${app}, 'k')`,
        ),
      );
    await expect(write('crew', org.orgId, reader.userId)).rejects.toThrow();
    await expect(write('ledger', other.orgId, outsider.userId)).rejects.toThrow();
    const refused = dbGuardRefusals(true);
    expect(refused).toHaveLength(2);
    expect(refused.join()).toContain('row-level security');
    // Changing or deleting someone else's row touches nothing.
    const changed = await withOrg(org.orgId, () =>
      db.execute(
        sql`update core.notification_items set read_at = now() where app <> 'ledger' or org_id <> ${org.orgId} returning id`,
      ),
    );
    expect(changed.rows).toEqual([]);
    const gone = await withOrg(org.orgId, () =>
      db.execute(
        sql`delete from core.notification_items where app <> 'ledger' or org_id <> ${org.orgId} returning id`,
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

  it('copies forward what an earlier release still writes to ledger.notifications', async () => {
    const made = await withOrg(org.orgId, () =>
      db.execute<{ id: string }>(
        sql`insert into ledger.notifications (org_id, user_id, kind, params, url) values (${org.orgId}::uuid, ${second.userId}::uuid, 'bill.approved', ${JSON.stringify({ number: 'BILL-7', vendor: 'Acme' })}::jsonb, '/bills/BILL-7') returning id`,
      ),
    );
    const id = made.rows[0]!.id;
    const copied = async () =>
      (
        await org.query(
          'select app, kind, url, params, read_at is not null as read from core.notification_items where id = $1',
          [id],
        )
      )[0];
    expect(await copied()).toEqual({
      app: 'ledger',
      kind: 'bill.approved',
      url: '/bills/BILL-7',
      params: { number: 'BILL-7', vendor: 'Acme' },
      read: false,
    });
    expect((await listNotifications(second, true)).rows.some((row) => row.id === id)).toBe(true);
    // The earlier release marks it read in its own table; the copy follows.
    await withOrg(org.orgId, () =>
      db.execute(
        sql`update ledger.notifications set read_at = now(), updated_at = now() where org_id = ${org.orgId}::uuid and id = ${id}::uuid`,
      ),
    );
    expect(await copied()).toMatchObject({ read: true });
  });

  it('copies the rows that existed once, keeps their ids, and is safe to run again', async () => {
    const backfill = readFileSync(
      new URL('../../../drizzle/0032_core_notifications.sql', import.meta.url),
      'utf8',
    )
      .split('--> statement-breakpoint')
      .at(-1)!;
    expect(backfill).toContain('ON CONFLICT (id) DO NOTHING');
    // A row from before the trigger existed: written with the trigger off, so only the backfill can copy it.
    const [old] = await org.query<{ id: string }>(
      `with off as (select set_config('session_replication_role', 'replica', true))
       insert into ledger.notifications(org_id, user_id, kind, params, url, read_at, created_at)
       select $1, $2, 'promise.missed', '{"customer":"Apex"}'::jsonb, '/customers/1', now() - interval '1 day', now() - interval '2 days' from off
       returning id`,
      [org.orgId, reader.userId],
    );
    expect(await org.query('select 1 from core.notification_items where id = $1', [old!.id])).toEqual([]);
    const total = async () =>
      (
        await org.query<{ n: number }>(
          "select count(*)::int as n from core.notification_items where app = 'ledger'",
        )
      )[0]!.n;
    const before = await total();
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    const [copy] = await org.query(
      `select c.kind, c.subject, c.url, c.params, c.archived_at, c.read_at = n.read_at as same_read, c.created_at = n.created_at as same_made
         from core.notification_items c join ledger.notifications n on n.id = c.id where c.id = $1`,
      [old!.id],
    );
    expect(copy).toEqual({
      kind: 'promise.missed',
      subject: null,
      url: '/customers/1',
      params: { customer: 'Apex' },
      archived_at: null,
      same_read: true,
      same_made: true,
    });
    // Every row of the old table is in the core table.
    expect(
      await org.query(
        'select n.id from ledger.notifications n where not exists (select 1 from core.notification_items c where c.id = n.id)',
      ),
    ).toEqual([]);
  });

  it('sweeps only what was read more than 90 days ago', async () => {
    const add = async (readDaysAgo: number | null) =>
      (
        await org.query<{ id: string }>(
          `insert into core.notification_items(org_id, user_id, app, kind, read_at)
           values ($1, $2, 'ledger', 'bill.approved', now() - make_interval(days => $3)) returning id`,
          [org.orgId, reader.userId, readDaysAgo],
        )
      )[0]!.id;
    const old = await add(91);
    const recent = await add(89);
    const unread = await add(null);
    // Another app's old row in the same workspace is not Ledger's to sweep.
    const [crew] = await org.query<{ id: string }>(
      `insert into core.notification_items(org_id, user_id, app, kind, read_at)
       values ($1, $2, 'crew', 'week_approved', now() - interval '200 days') returning id`,
      [org.orgId, reader.userId],
    );
    const result = await runCleanup();
    expect(result.notificationsRemoved).toBeGreaterThanOrEqual(1);
    const left = await org.query<{ id: string }>(
      'select id from core.notification_items where id = any($1::uuid[])',
      [[old, recent, unread, crew!.id]],
    );
    expect(left.map((row) => row.id).sort()).toEqual([recent, unread, crew!.id].sort());
  });

  it("removes the workspace's Ledger notifications with its books, and nobody else's", async () => {
    const count = async () =>
      (
        await org.query<{ app: string; n: number }>(
          'select app, count(*)::int as n from core.notification_items where org_id = $1 group by app order by app',
          [org.orgId],
        )
      ).map((row) => row.app);
    expect(await count()).toEqual(['crew', 'ledger']);
    const elsewhere = await other.query('select id from core.notification_items where org_id = $1', [
      other.orgId,
    ]);
    await withOrg(org.orgId, () => db.transaction((tx) => purgeLedgerRows(tx, org.orgId)));
    expect(await count()).toEqual(['crew']);
    expect(
      await other.query('select id from core.notification_items where org_id = $1', [other.orgId]),
    ).toEqual(elsewhere);
  });
});
