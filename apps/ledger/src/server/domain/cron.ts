/**
 * Scheduled work (docs/ledger/SPEC.md 1, 3.3, 5.7). Cross workspace by design, so each step runs
 * under `asSystem` with its reason; every org fan out checks the plan gate first (full access only).
 *   tick    (every 5 minutes) people who left an org lose their Ledger role row.
 *   cleanup (daily)           import raw rows after the 7 day undo window, read notifications
 *                             after 90 days, sync runs after 30 days, processed bridge events
 *                             after 7 days (failed after 30).
 *           Recurring invoice drafts due today in each org's time zone (4.5.9), recurring bill
 *           drafts due today (4.7.4: drafts only, never approved, posted or emailed), program invoices
 *           for each program's last finished period (9.5, counted with the recurring drafts), and invoice
 *           emails still queued for Resend (a retry; the outbox in local dev is never sent).
 *           Promises to pay that came due (kept or missed, 4.6.3), then payment reminders at 09:00
 *           org time on working days (4.6.2), delivered after their transaction.
 *           The accounting sync (8.5): the outbox worker for each workspace with QuickBooks
 *           connected, then the webhook notifications that settled and, every 30 minutes, the
 *           change feed. A workspace without QuickBooks costs one cheap query.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { orgLedgerAccess } from '@/server/entitlements';
import { todayInZone } from '@/lib/dates';
import { deliverQueuedInvoiceEmails } from './invoice-email';
import { deliverQueuedEstimateEmails } from './estimate-mail';
import { makeDueRecurringDrafts } from './recurring';
import { makeDueRecurringBills } from './recurring-bills';
import { draftDueProgramInvoices } from './program-invoices';
import { takeInWmsBills } from './wms-bills';
import { checkPromises } from './collections';
import { deliverReminders, runReminders } from './reminders';
import { runSyncWorker } from './sync-worker';
import { readRemoteChanges } from './sync-remote';
import type { DomainContext } from './_shared';

const count = (result: { rowCount?: number | null }): number => result.rowCount ?? 0;

export interface TickResult {
  readonly orgs: number;
  readonly rolesRemoved: number;
  readonly recurringDrafts: number;
  readonly recurringClosedMonth: number;
  /** Draft bills made by recurring bills (never approved or posted by the tick). */
  readonly recurringBills: number;
  /** Recurring bill runs dated in a closed month, skipped. */
  readonly recurringBillsClosedMonth: number;
  /** Invoice drafts made or redrawn from warehouse bills. */
  readonly wmsDrafts: number;
  readonly emailsTried: number;
  readonly promisesKept: number;
  readonly promisesMissed: number;
  readonly reminders: number;
  readonly syncPushed: number;
  readonly syncFailed: number;
  readonly remoteChanges: number;
  readonly failures: number;
}

/** The workspace a scheduled step acts in, as Ledger itself (no person). */
function automationContext(org: { id: string; slug: string }): DomainContext {
  return {
    orgId: org.id,
    orgSlug: org.slug,
    userId: 'automation',
    userName: 'Ledger',
    orgRole: 'owner',
    actorKind: 'automation',
  };
}

export async function runTick(): Promise<TickResult> {
  const totals = {
    orgs: 0,
    rolesRemoved: 0,
    recurringDrafts: 0,
    recurringClosedMonth: 0,
    recurringBills: 0,
    recurringBillsClosedMonth: 0,
    wmsDrafts: 0,
    emailsTried: 0,
    promisesKept: 0,
    promisesMissed: 0,
    reminders: 0,
    syncPushed: 0,
    syncFailed: 0,
    remoteChanges: 0,
    failures: 0,
  };
  for (const org of await asSystem('cron: identify scheduled Ledger workspaces', () => scheduledScopes(db))) {
    const result = await tickWorkspace(org);
    for (const key of Object.keys(totals) as (keyof TickResult)[]) totals[key] += result[key];
  }
  return totals;
}
async function tickWorkspace(scope: string | undefined): Promise<TickResult> {
  return asSystem(
    'cron tick: fan out over every org with Ledger',
    async () => {
      const orgs = await db.execute<{ id: string; slug: string; timezone: string }>(
        sql`select o.id, o.slug, s.timezone from core.organization o join ledger.settings s on s.org_id = o.id`,
      );
      // View only and locked workspaces get no scheduled work: a scheduled step only makes changes.
      const gates = await Promise.all(
        orgs.rows.map(async (org) => ((await orgLedgerAccess(org)) === 'full' ? org : null)),
      );
      const openOrgs = gates.filter((org): org is (typeof orgs.rows)[number] => org !== null);
      const open = openOrgs.map((org) => org.id);
      if (open.length === 0)
        return {
          orgs: 0,
          rolesRemoved: 0,
          recurringDrafts: 0,
          recurringClosedMonth: 0,
          recurringBills: 0,
          recurringBillsClosedMonth: 0,
          wmsDrafts: 0,
          emailsTried: 0,
          promisesKept: 0,
          promisesMissed: 0,
          reminders: 0,
          syncPushed: 0,
          syncFailed: 0,
          remoteChanges: 0,
          failures: 0,
        };
      const synced = await db.execute<{ org_id: string }>(
        sql`select org_id from ledger.sync_connections where status = 'connected' and mapped_at is not null`,
      );
      const withSync = new Set(synced.rows.map((row) => row.org_id));
      let syncPushed = 0;
      let syncFailed = 0;
      let remoteChanges = 0;
      const removed = await db.execute(
        sql`delete from ledger.member_roles r
           where r.org_id in (${sql.join(
             open.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})
             and not exists (select 1 from core.member m where m.organization_id = r.org_id and m.user_id = r.user_id)`,
      );
      let recurringDrafts = 0;
      let recurringClosedMonth = 0;
      let recurringBills = 0;
      let recurringBillsClosedMonth = 0;
      let wmsDrafts = 0;
      let emailsTried = 0;
      let failures = 0;
      let promisesKept = 0;
      let promisesMissed = 0;
      let reminders = 0;
      for (const org of openOrgs) {
        const ctx = automationContext(org);
        try {
          const run = await makeDueRecurringDrafts(ctx, todayInZone(org.timezone));
          recurringDrafts += run.made;
          recurringClosedMonth += run.closedMonth;
          failures += run.failed;
          // Its own guard: a recurring bill problem never holds up the steps after it.
          const billRun = await makeDueRecurringBills(ctx, todayInZone(org.timezone)).catch(
            (error: unknown) => {
              console.error('[ledger] recurring bills step failed', {
                orgId: org.id,
                error: error instanceof Error ? error.message : String(error),
              });
              return null;
            },
          );
          recurringBills += billRun?.made ?? 0;
          recurringBillsClosedMonth += billRun?.closedMonth ?? 0;
          failures += billRun ? billRun.failed : 1;
          const programs = await draftDueProgramInvoices(ctx, todayInZone(org.timezone));
          recurringDrafts += programs.made;
          failures += programs.failed;
          const bills = await takeInWmsBills(ctx);
          wmsDrafts += bills.drafted;
          failures += bills.failed;
          const mail = await deliverQueuedInvoiceEmails(ctx);
          emailsTried += mail.tried;
          emailsTried += await deliverQueuedEstimateEmails(ctx);
          failures += mail.failures;
          const promises = await checkPromises(ctx, todayInZone(org.timezone));
          promisesKept += promises.kept;
          promisesMissed += promises.missed;
          const reminded = await runReminders(ctx);
          reminders += reminded.emails;
          failures += await deliverReminders(
            ctx,
            reminded.queued.map((item) => item.emailId),
          );
          if (withSync.has(org.id)) {
            const pushed = await runSyncWorker(ctx);
            syncPushed += pushed.pushed + pushed.voided;
            syncFailed += pushed.failed + pushed.parked;
            const remote = await readRemoteChanges(ctx);
            remoteChanges += remote.conflicts + remote.madeInRemote;
          }
        } catch (error) {
          // One workspace's problem never stops the others; it is logged with its org id.
          failures += 1;
          console.error('[ledger] cron tick step failed', {
            orgId: org.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        orgs: open.length,
        rolesRemoved: count(removed),
        recurringDrafts,
        recurringClosedMonth,
        recurringBills,
        recurringBillsClosedMonth,
        wmsDrafts,
        emailsTried,
        promisesKept,
        promisesMissed,
        reminders,
        syncPushed,
        syncFailed,
        remoteChanges,
        failures,
      };
    },
    scope,
  );
}

export async function runCleanup(): Promise<Record<string, number>> {
  const totals: Record<string, number> = {};
  for (const org of await asSystem('cron: identify scheduled Ledger workspaces', () => scheduledScopes(db))) {
    const result = await cleanupWorkspace(org);
    for (const [key, n] of Object.entries(result)) totals[key] = (totals[key] ?? 0) + n;
  }
  return totals;
}
async function cleanupWorkspace(scope: string | undefined) {
  return asSystem(
    'cron cleanup: retention across every org',
    async () => {
      const rows = await db.execute(
        sql`update ledger.import_rows r set raw = null from ledger.import_batches b where b.id = r.batch_id and r.raw is not null and b.created_at < now() - interval '7 days'`,
      );
      const notes = await db.execute(
        sql`delete from ledger.notifications where read_at is not null and read_at < now() - interval '90 days'`,
      );
      const runs = await db.execute(
        sql`delete from ledger.sync_runs where started_at < now() - interval '30 days'`,
      );
      await db.execute(
        sql`delete from ledger.sync_remote_events where (processed_at is not null and processed_at < now() - interval '7 days') or received_at < now() - interval '30 days'`,
      );
      const events = await db.execute(
        sql`delete from ledger.bridge_events where (processed_at is not null and processed_at < now() - interval '7 days') or (parked_at is not null and parked_at < now() - interval '30 days')`,
      );
      return {
        importRowsCleared: count(rows),
        notificationsRemoved: count(notes),
        syncRunsRemoved: count(runs),
        bridgeEventsRemoved: count(events),
      };
    },
    scope,
  );
}

// A restricted service obtains only IDs before entering each workspace.
// The legacy owner path remains a single pass until the separate cutover.
async function scheduledScopes(database: typeof db): Promise<(string | undefined)[]> {
  if (!/^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')) return [undefined];
  const result = await asSystem('cron: list scheduled workspace IDs', () =>
    database.execute<{ org_id: string }>(sql`select org_id from core.scheduled_workspaces()`),
  );
  return result.rows.map((row) => row.org_id);
}
