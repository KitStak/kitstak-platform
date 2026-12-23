/**
 * KitStak Ledger as the place billing lives (docs/ledger/SPEC.md 9.4).
 *
 * Ledger's sent invoices come in as billed memo rows (`kind = 'invoice'`, never profit), its credit
 * notes as the same below zero, and its approved bill and expense lines that carry a Pulse cost
 * category as cost rows, all with `source = 'ledger'` and `source_ref = ledger:line:<id>`, read
 * through `@kitstak/ledger-bridge` (`feedForPulse`).
 *
 *  - Billed from one place: once Ledger has sent its first invoice, `settings.billed_source` turns to
 *    `ledger`, the WMS sync stops bringing warehouse bills in as billed memo, and the WMS billed rows
 *    in open months are taken out, so a bill and its invoice never both count. Closed months keep
 *    what they had.
 *  - A line that left Ledger (a void, a deleted bill) is taken out here in open months.
 *  - Rows in a closed month are never written or removed; they are counted as skipped.
 *  - Ledger rows cannot be changed in Pulse by a person (entries.ts); change them in Ledger.
 *  - What each invoice collected is kept beside it in `invoice_collections` (EVT-06). It is cash, not
 *    revenue: no job, profit or closed month reads it, so it is kept in step whatever month it is in.
 *  - One run per workspace at a time (the five minute lease on `sync_state`, source `ledger`).
 *
 * Ledger is optional: when Ledger is not in this workspace's plan, or the ledger schema is
 * not in this database, the sync is skipped quietly and Pulse works as before.
 */
import { LEASE_MINUTES, withSyncHeartbeat } from './sync-heartbeat';
import { runFeedPull } from '@kitstak/db/feed-pulls';
import { orgPulseAccess } from '@/server/entitlements';
import { providerFor } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  collectionsForPulse,
  feedForPulse,
  ledgerAvailability,
  ledgerHasSentInvoices,
  type BridgeExecutor,
  type PulseCollectionRow,
  type PulseFeedRow,
} from '@kitstak/ledger-bridge';
import type { SiblingUse } from '@kitstak/entitlements';
import { orgSiblingLevels } from '@/server/entitlements';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { readPrograms } from '@/server/integrations/programs';
import { siblingDb, tableExists } from '@/server/integrations/detect';
import { logSoftFail } from '@/server/integrations/log';
import { isDomainError } from '@/server/errors';
import { COST_CATEGORIES, type CostCategory } from '@/lib/constants';
import { monthStart, rows, type DomainContext } from './_shared';
import { requirePulse } from './access';
import { deleteCost, deleteRevenue, saveCost, saveRevenue } from './entries';
import { closedMonths } from './recalc';

/** How far back the feed is kept in step. */
export const LEDGER_SYNC_DAYS = 400;
const STALE_MINUTES = 10;

const ledgerDb = (): BridgeExecutor => siblingDb as unknown as BridgeExecutor;
const asIntegration = (ctx: DomainContext): DomainContext => ({ ...ctx, actorKind: 'integration' });
const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

export interface LedgerSyncTally {
  created: number;
  updated: number;
  removed: number;
  skipped: number;
  skippedClosed: number;
  /** WMS billed rows taken out when billing moved to Ledger. */
  wmsRemoved: number;
  /** Rows Pulse refused, with the reason; picked up again on a later run. */
  refused: { ref: string; reason: string }[];
}

export interface LedgerSyncResultDTO {
  readonly status: 'ok' | 'failed' | 'skipped';
  readonly busy?: true;
  readonly created: number;
  readonly updated: number;
  readonly removed: number;
  readonly skippedClosed: number;
  readonly message: string;
}

/**
 * Ledger allows the use (CR-4) and its tables are in this database. Never throws. The default is
 * `write`, full access only: the feed sync, the invoice links and the switch that stops Pulse
 * making its own repeating costs (`ledgerMakesRepeats` in overhead.ts) all need Ledger active.
 * Only a pure display read passes `read`, which also answers true while Ledger is view only.
 */
export const ledgerReady = scoped(async function ledgerReady(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  return (await ledgerReadiness(ctx, use)) === true;
});

/**
 * Like `ledgerReady`, but says when it could not tell: `null` when the access check threw (logged) or
 * the table check answered with an error (`ledgerAvailability` never throws; it answers
 * `reason: 'error'`). A caller that saves what it decides (the repeating cost hand over, F-130) must
 * not read a passing error as "Ledger is off". Never throws.
 */
export const ledgerReadiness = scoped(async function ledgerReadiness(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean | null> {
  try {
    if ((await orgSiblingLevels(ctx.orgId, [providerFor('pulse.ledger.feed')], use)).ledger === 'off')
      return false;
    const availability = await ledgerAvailability(ledgerDb());
    if (!availability.available && availability.reason === 'error') {
      logSoftFail(ctx.orgId, 'ledger.ready', new Error('The Ledger table check failed.'));
      return null;
    }
    return availability.available;
  } catch (error) {
    logSoftFail(ctx.orgId, 'ledger.ready', error);
    return null;
  }
});

interface HeldRevenue {
  readonly id: string;
  readonly source_ref: string;
  readonly amount_cents: string;
  readonly revenue_date: string;
  readonly job_id: string | null;
  readonly client_id: string;
}

interface HeldCost {
  readonly id: string;
  readonly source_ref: string;
  readonly amount_cents: string;
  readonly cost_date: string;
  readonly category: string;
  readonly job_id: string | null;
  readonly client_id: string | null;
}

/**
 * Saves one row; a row Pulse refuses (a validation rule, such as a date after today) is counted as
 * skipped and the run goes on, so one row cannot fail the whole sync. Other errors still stop it.
 */
async function keepGoing(
  tally: LedgerSyncTally,
  ref: string,
  save: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await save();
    return true;
  } catch (error) {
    if (!isDomainError(error)) throw error;
    tally.skipped += 1;
    tally.refused.push({ ref, reason: error.message });
    return false;
  }
}

const isCategory = (value: string | null): value is CostCategory =>
  value !== null && (COST_CATEGORIES as readonly string[]).includes(value);

/** Turns billing over to Ledger once it has sent an invoice, and takes WMS billed rows out of open months. */
async function moveBillingToLedger(
  ctx: DomainContext,
  tally: LedgerSyncTally,
  closed: ReadonlySet<string>,
): Promise<void> {
  const [setting] = await rows<{ billed_source: string }>(
    db,
    sql`SELECT billed_source FROM pulse.settings WHERE org_id = ${ctx.orgId}`,
  );
  if (setting?.billed_source !== 'ledger') {
    if (!(await ledgerHasSentInvoices(ledgerDb(), ctx.orgId))) return;
    await db.execute(
      sql`UPDATE pulse.settings SET billed_source = 'ledger', updated_at = now() WHERE org_id = ${ctx.orgId}`,
    );
  }
  const wms = await rows<{ id: string; revenue_date: string }>(
    db,
    sql`SELECT id, revenue_date::text AS revenue_date FROM pulse.revenue_entries
         WHERE org_id = ${ctx.orgId} AND source = 'wms' AND kind = 'invoice' AND source_ref LIKE 'wms:bill:%' AND deleted_at IS NULL`,
  );
  for (const row of wms) {
    if (closed.has(monthStart(row.revenue_date))) continue;
    await deleteRevenue(ctx, row.id);
    tally.wmsRemoved += 1;
  }
}

async function syncRevenue(
  ctx: DomainContext,
  feed: readonly PulseFeedRow[],
  tally: LedgerSyncTally,
  closed: ReadonlySet<string>,
  from: string,
): Promise<void> {
  const clients = await rows<{ id: string; core_customer_id: string }>(
    db,
    sql`SELECT id, core_customer_id::text AS core_customer_id FROM pulse.clients WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND core_customer_id IS NOT NULL`,
  );
  const clientByCustomer = new Map(clients.map((client) => [client.core_customer_id, client.id]));
  const jobs = new Set(
    (
      await rows<{ id: string }>(
        db,
        sql`SELECT id FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL`,
      )
    ).map((job) => job.id),
  );
  const held = await rows<HeldRevenue>(
    db,
    sql`SELECT id, source_ref, amount_cents::text AS amount_cents, revenue_date::text AS revenue_date, job_id, client_id FROM pulse.revenue_entries
         WHERE org_id = ${ctx.orgId} AND source = 'ledger' AND deleted_at IS NULL AND revenue_date >= ${from}::date`,
  );
  const byRef = new Map(held.map((row) => [row.source_ref, row]));
  const seen = new Set<string>();
  for (const line of feed) {
    if (line.kind !== 'revenue') continue;
    seen.add(line.ref);
    const jobId = line.jobId && jobs.has(line.jobId) ? line.jobId : null;
    const clientId = line.clientCustomerId ? (clientByCustomer.get(line.clientCustomerId) ?? null) : null;
    if (!jobId && !clientId) {
      tally.skipped += 1;
      continue;
    }
    const have = byRef.get(line.ref);
    if (
      have &&
      have.amount_cents === line.amountCents &&
      have.revenue_date === line.entryDate &&
      have.job_id === jobId &&
      (jobId || have.client_id === clientId)
    )
      continue;
    if (closed.has(monthStart(line.entryDate)) || (have && closed.has(monthStart(have.revenue_date)))) {
      tally.skippedClosed += 1;
      continue;
    }
    const saved = await keepGoing(tally, line.ref, () =>
      saveRevenue(ctx, {
        id: have?.id ?? null,
        jobId,
        clientId: jobId ? null : clientId,
        revenueDate: line.entryDate,
        kind: 'invoice',
        description: line.label,
        amountCents: Number(line.amountCents),
        invoiceNumber: line.documentNumber,
        serviceLabel: line.serviceLabel,
        approved: true,
        source: 'ledger',
        sourceRef: line.ref,
      }),
    );
    if (!saved) continue;
    if (have) tally.updated += 1;
    else tally.created += 1;
  }
  for (const row of held) {
    if (seen.has(row.source_ref)) continue;
    if (closed.has(monthStart(row.revenue_date))) {
      tally.skippedClosed += 1;
      continue;
    }
    await deleteRevenue(ctx, row.id);
    tally.removed += 1;
  }
}

async function syncCosts(
  ctx: DomainContext,
  feed: readonly PulseFeedRow[],
  tally: LedgerSyncTally,
  closed: ReadonlySet<string>,
  from: string,
): Promise<void> {
  const clients = await rows<{ id: string; core_customer_id: string }>(
    db,
    sql`SELECT id, core_customer_id::text AS core_customer_id FROM pulse.clients WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL AND core_customer_id IS NOT NULL`,
  );
  const clientByCustomer = new Map(clients.map((client) => [client.core_customer_id, client.id]));
  const jobs = new Set(
    (
      await rows<{ id: string }>(
        db,
        sql`SELECT id FROM pulse.jobs WHERE org_id = ${ctx.orgId} AND deleted_at IS NULL`,
      )
    ).map((job) => job.id),
  );
  const held = await rows<HeldCost>(
    db,
    sql`SELECT id, source_ref, amount_cents::text AS amount_cents, cost_date::text AS cost_date, category, job_id, client_id FROM pulse.cost_entries
         WHERE org_id = ${ctx.orgId} AND source = 'ledger' AND deleted_at IS NULL AND cost_date >= ${from}::date`,
  );
  const byRef = new Map(held.map((row) => [row.source_ref, row]));
  const seen = new Set<string>();
  for (const line of feed) {
    if (line.kind !== 'cost' || !isCategory(line.category)) continue;
    const category = line.category;
    seen.add(line.ref);
    const jobId = line.jobId && jobs.has(line.jobId) ? line.jobId : null;
    const clientId =
      !jobId && line.clientCustomerId ? (clientByCustomer.get(line.clientCustomerId) ?? null) : null;
    if (line.scope !== 'company' && !jobId && !clientId) {
      tally.skipped += 1;
      continue;
    }
    const have = byRef.get(line.ref);
    if (
      have &&
      have.amount_cents === line.amountCents &&
      have.cost_date === line.entryDate &&
      have.category === line.category &&
      have.job_id === jobId &&
      have.client_id === clientId
    )
      continue;
    if (closed.has(monthStart(line.entryDate)) || (have && closed.has(monthStart(have.cost_date)))) {
      tally.skippedClosed += 1;
      continue;
    }
    const saved = await keepGoing(tally, line.ref, () =>
      saveCost(ctx, {
        id: have?.id ?? null,
        jobId,
        clientId,
        costDate: line.entryDate,
        category,
        amountCents: Number(line.amountCents),
        vendor: line.label,
        reference: line.documentNumber,
        source: 'ledger',
        sourceRef: line.ref,
      }),
    );
    if (!saved) continue;
    if (have) tally.updated += 1;
    else tally.created += 1;
  }
  for (const row of held) {
    if (seen.has(row.source_ref)) continue;
    if (closed.has(monthStart(row.cost_date))) {
      tally.skippedClosed += 1;
      continue;
    }
    await deleteCost(ctx, row.id);
    tally.removed += 1;
  }
}

/** Cash collected per invoice, keyed by the invoice, so a second run or a repeated event changes nothing. */
async function syncCollections(
  ctx: DomainContext,
  feed: readonly PulseCollectionRow[],
  from: string,
): Promise<void> {
  const gone = feed.filter((row) => !row.live).map((row) => row.invoiceId);
  await db.execute(
    sql`WITH feed AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(feed.filter((row) => row.live))}::jsonb)
            AS f("invoiceId" uuid, "customerId" uuid, "number" text, "issueDate" date, "currency" text,
                 "totalCents" bigint, "collectedCents" bigint, "balanceCents" bigint)
        ), gone AS (
          DELETE FROM pulse.invoice_collections c
           WHERE c.org_id = ${ctx.orgId}
             AND (c.invoice_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(gone)}::jsonb))
                  OR (c.issue_date >= ${from}::date AND NOT EXISTS (SELECT 1 FROM feed f WHERE f."invoiceId" = c.invoice_id)))
        )
        INSERT INTO pulse.invoice_collections AS c
               (org_id, invoice_id, core_customer_id, invoice_number, issue_date, currency, total_cents, collected_cents, balance_cents)
        SELECT ${ctx.orgId}, f."invoiceId", f."customerId", f."number", f."issueDate", f."currency", f."totalCents", f."collectedCents", f."balanceCents" FROM feed f
        ON CONFLICT (org_id, invoice_id) DO UPDATE
           SET core_customer_id = excluded.core_customer_id, invoice_number = excluded.invoice_number, issue_date = excluded.issue_date,
               currency = excluded.currency, total_cents = excluded.total_cents, collected_cents = excluded.collected_cents,
               balance_cents = excluded.balance_cents, updated_at = now()
         WHERE (c.core_customer_id, c.invoice_number, c.issue_date, c.currency, c.total_cents, c.collected_cents, c.balance_cents)
               IS DISTINCT FROM (excluded.core_customer_id, excluded.invoice_number, excluded.issue_date, excluded.currency, excluded.total_cents, excluded.collected_cents, excluded.balance_cents)`,
  );
}

/** The work of one run. Exported for the database test. */
export const syncLedgerFeed = scoped(async function syncLedgerFeed(
  ctx: DomainContext,
  tally: LedgerSyncTally,
  today: string = isoDay(new Date()),
): Promise<void> {
  const from = isoDay(new Date(Date.parse(`${today}T00:00:00Z`) - LEDGER_SYNC_DAYS * 86_400_000));
  // Only up to today: Pulse keeps no rows dated ahead (a bill dated next week comes in on that day).
  const feed = await feedForPulse(ledgerDb(), ctx.orgId, { from, to: today });
  const collections = await collectionsForPulse(ledgerDb(), ctx.orgId, { from });
  if (feed === null || collections === null) throw new Error('Ledger could not be read.');
  const closed = await closedMonths(db, ctx.orgId);
  const writer = asIntegration(ctx);
  await moveBillingToLedger(writer, tally, closed);
  await syncRevenue(writer, feed, tally, closed, from);
  await syncCosts(writer, feed, tally, closed, from);
  await syncCollections(ctx, collections, from);
});

function resultMessage(tally: LedgerSyncTally): string {
  const parts: string[] = [];
  if (tally.created > 0) parts.push(`${tally.created} added`);
  if (tally.updated > 0) parts.push(`${tally.updated} updated`);
  if (tally.removed > 0) parts.push(`${tally.removed} taken out because they left Ledger`);
  if (tally.wmsRemoved > 0)
    parts.push(`${tally.wmsRemoved} warehouse bills taken out because billing now comes from Ledger`);
  if (tally.skippedClosed > 0) parts.push(`${tally.skippedClosed} left out because the month is closed`);
  const refused = tally.refused.length;
  const unmatched = tally.skipped - refused;
  if (unmatched > 0) parts.push(`${unmatched} skipped because their customer is not a Pulse client`);
  if (refused > 0) parts.push(`${refused} skipped because Pulse could not take them yet`);
  return parts.length === 0 ? 'Everything from Ledger is already here.' : `From Ledger: ${parts.join(', ')}.`;
}

/** One Ledger sync with the lease. Never throws. */
export const runLedgerSync = scoped(async function runLedgerSync(
  ctx: DomainContext,
  trigger: 'manual' | 'page' | 'cron' | 'event',
  renewNotes?: () => Promise<void>,
): Promise<LedgerSyncResultDTO> {
  const none = { created: 0, updated: 0, removed: 0, skippedClosed: 0 };
  if (!(await ledgerReady(ctx)))
    return { ...none, status: 'skipped', message: 'KitStak Ledger is not connected for this workspace.' };
  const active = { until: '' };
  try {
    const [lease] = await rows<{ lease_until: string }>(
      db,
      sql`INSERT INTO pulse.sync_state (org_id, source, locked_until) VALUES (${ctx.orgId}, 'ledger', clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}))
          ON CONFLICT (org_id, source) DO UPDATE SET locked_until = clock_timestamp() + make_interval(mins => ${LEASE_MINUTES}), updated_at = clock_timestamp()
            WHERE pulse.sync_state.locked_until IS NULL OR pulse.sync_state.locked_until <= clock_timestamp()
          RETURNING locked_until::text AS lease_until`,
    );
    if (!lease)
      return {
        ...none,
        status: 'skipped',
        busy: true,
        message: 'A sync is already running. Try again in a minute.',
      };
    active.until = lease.lease_until;
  } catch {
    return { ...none, status: 'skipped', message: 'Sync could not start. Try again in a minute.' };
  }
  const [run] = await rows<{ id: string }>(
    db,
    sql`INSERT INTO pulse.sync_runs (org_id, source, status, trigger) VALUES (${ctx.orgId}, 'ledger', 'running', ${trigger}) RETURNING id`,
  );
  const tally: LedgerSyncTally = {
    created: 0,
    updated: 0,
    removed: 0,
    skipped: 0,
    skippedClosed: 0,
    wmsRemoved: 0,
    refused: [],
  };
  let failure: string | null = null;
  try {
    await withSyncHeartbeat(ctx, 'ledger', active, () => syncLedgerFeed(ctx, tally), renewNotes);
    if (tally.refused.length > 0)
      console.warn('[pulse] ledger rows refused', { orgId: ctx.orgId, refused: tally.refused.slice(0, 20) });
  } catch (error) {
    failure = isDomainError(error)
      ? error.message
      : 'Something went wrong while reading Ledger. Rows already brought in stay. Try again.';
    console.error('[pulse] ledger sync failed', { orgId: ctx.orgId, error });
  }
  const status = failure ? 'failed' : 'ok';
  const counts = { wmsRemoved: tally.wmsRemoved, removed: tally.removed };
  try {
    if (run) {
      await db.execute(
        sql`UPDATE pulse.sync_runs SET finished_at = now(), status = ${status}, created = ${tally.created}, updated = ${tally.updated + tally.removed + tally.wmsRemoved}, skipped = ${tally.skipped},
                   skipped_closed = ${tally.skippedClosed}, error = ${failure}, updated_at = now() WHERE id = ${run.id}`,
      );
    }
    await db.execute(
      sql`UPDATE pulse.sync_state
             SET locked_until = NULL, last_run_at = now(), last_status = ${status}, last_error = ${failure},
                 last_ok_at = CASE WHEN ${status} = 'ok' THEN now() ELSE last_ok_at END,
                 counts = CASE WHEN ${status} = 'ok' THEN ${JSON.stringify(counts)}::jsonb ELSE counts END, updated_at = now()
           WHERE org_id = ${ctx.orgId} AND source = 'ledger' AND locked_until = ${active.until}::timestamptz`,
    );
  } catch (error) {
    console.error('[pulse] ledger sync state not saved', { orgId: ctx.orgId, error });
  }
  return {
    status,
    created: tally.created,
    updated: tally.updated,
    removed: tally.removed + tally.wmsRemoved,
    skippedClosed: tally.skippedClosed,
    message: failure ?? resultMessage(tally),
  };
});

/** "Sync now" for Ledger on Connected apps. */
export const syncLedgerNow = scoped(async function syncLedgerNow(
  ctx: DomainContext,
): Promise<LedgerSyncResultDTO> {
  await requirePulse(ctx, 'job:manage');
  return runLedgerSync(ctx, 'manual');
});

/**
 * Background refresh from a page load or the cron tick: runs when the last run is older than ten
 * minutes. The shared claim loop in syncIfStale handles ledger_doc_changed notes.
 */
export const ledgerSyncIfStale = scoped(async function ledgerSyncIfStale(
  ctx: DomainContext,
  trigger: 'page' | 'cron' = 'page',
  handledNotes = false,
): Promise<void> {
  try {
    if (!(await ledgerReady(ctx))) return;
    if ((await orgPulseAccess(ctx.orgId)) !== 'full') return;
    if (
      await runFeedPull(
        db,
        ctx.orgId,
        'pulse',
        'ledger',
        async () => (await runLedgerSync(ctx, trigger)).status,
      )
    )
      return;
    if (handledNotes) return;
    const [state] = await rows<{ stale: boolean }>(
      db,
      sql`SELECT (last_run_at IS NULL OR last_run_at < now() - make_interval(mins => ${STALE_MINUTES})) AS stale
            FROM pulse.sync_state WHERE org_id = ${ctx.orgId} AND source = 'ledger'`,
    );
    if (!state || state.stale) await runLedgerSync(ctx, trigger);
  } catch (error) {
    logSoftFail(ctx.orgId, 'ledger.syncIfStale', error);
  }
});

export interface LedgerConnectionDTO {
  /**
   * `view_only`: Ledger is view only (CR-4 `read`): what it already sent stays in Pulse and the
   * card shows, but nothing syncs and Sync now is gone until Ledger is active again.
   */
  readonly state: 'connected' | 'view_only' | 'not_set_up';
  readonly url: string;
  readonly lastSyncedAt: string | null;
  readonly lastStatus: string | null;
  readonly lastError: string | null;
  /** Where billed comes from now. */
  readonly billedSource: 'wms' | 'ledger';
  readonly liveRevenue: number;
  readonly liveCosts: number;
}

/** Ledger's base address for links (NEXT_PUBLIC_LEDGER_URL). */
export function ledgerUrl(): string {
  return (process.env.NEXT_PUBLIC_LEDGER_URL || 'http://localhost:3700').replace(/\/+$/, '');
}

/** The KitStak Ledger card on Connected apps. */
export const getLedgerConnection = scoped(async function getLedgerConnection(
  ctx: DomainContext,
): Promise<LedgerConnectionDTO> {
  await requirePulse(ctx, 'pulse:read');
  // `ready` (write) is what syncs; `shown` (read) also finds a view only Ledger, for the card only.
  const [ready, shown] = await Promise.all([ledgerReady(ctx), ledgerReady(ctx, 'read')]);
  const [state] = await rows<{
    last_ok_at: string | null;
    last_status: string | null;
    last_error: string | null;
  }>(
    db,
    sql`SELECT to_char(last_ok_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_ok_at, last_status, last_error
          FROM pulse.sync_state WHERE org_id = ${ctx.orgId} AND source = 'ledger'`,
  );
  const [counts] = await rows<{ revenue: number; costs: number; billed_source: string | null }>(
    db,
    sql`SELECT (SELECT count(*)::int FROM pulse.revenue_entries WHERE org_id = ${ctx.orgId} AND source = 'ledger' AND deleted_at IS NULL) AS revenue,
               (SELECT count(*)::int FROM pulse.cost_entries WHERE org_id = ${ctx.orgId} AND source = 'ledger' AND deleted_at IS NULL) AS costs,
               (SELECT billed_source FROM pulse.settings WHERE org_id = ${ctx.orgId}) AS billed_source`,
  );
  return {
    state: ready ? 'connected' : shown ? 'view_only' : 'not_set_up',
    url: ledgerUrl(),
    lastSyncedAt: state?.last_ok_at ?? null,
    lastStatus: state?.last_status ?? null,
    lastError: state?.last_status === 'failed' ? (state.last_error ?? null) : null,
    billedSource: counts?.billed_source === 'ledger' ? 'ledger' : 'wms',
    liveRevenue: counts?.revenue ?? 0,
    liveCosts: counts?.costs ?? 0,
  };
});

/**
 * Jobs that bill through a KitStak Projects program (`core.record_links` bills_to), with the
 * program's name only when visible. Ledger invoices those from the program, never as a Pulse job (SPEC 9.5). Empty
 * when the link or program tables are missing. Never throws.
 */
export const jobsBilledThroughPrograms = scoped(async function jobsBilledThroughPrograms(
  ctx: DomainContext,
  jobIds: readonly string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const ids = [...new Set(jobIds)].filter((id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  if (ids.length === 0) return out;
  try {
    if (!(await tableExists('core.record_links')) || !(await tableExists('pm.projects'))) return out;
    const found = await siblingDb.execute<{ job_id: string; program_id: string }>(
      sql`select distinct on (l.to_uuid) l.to_uuid as job_id, p.id as program_id
            from core.record_links l join pm.projects p on p.org_id = l.org_id and p.id = l.from_uuid and p.deleted_at is null
           where l.org_id = ${ctx.orgId} and l.from_type = 'pm_program' and l.to_type = 'pulse_job' and l.relation = 'bills_to'
             and l.to_uuid in (${sql.join(
               ids.map((id) => sql`${id}`),
               sql`, `,
             )})
           order by l.to_uuid, l.created_at`,
    );
    // The billing instruction survives a lost grant or failed name lookup.
    for (const row of found.rows) out.set(row.job_id, null);
    const programs = await readPrograms(
      ctx,
      found.rows.map((row) => row.program_id),
    );
    for (const row of found.rows) {
      const program = programs.get(row.program_id);
      if (program && !program.deleted) out.set(row.job_id, program.name);
    }
  } catch (error) {
    logSoftFail(ctx.orgId, 'ledger.programJobs', error);
  }
  return out;
});
