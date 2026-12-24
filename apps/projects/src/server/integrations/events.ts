/**
 * Drains pm.integration_events, the legacy inbox, alongside core outbox signals:
 *
 *   record_status_changed  a linked CRM deal/account moved stage, a WMS order shipped…
 *                          → "When the linked deal changes stage" / "When the linked order ships"
 *                            automations (runLinkStatusAutomations) + an inbox note to the
 *                            assignees of open linked tasks
 *   record_status_changed  with payload.wake 'crm_deal_won': a CRM deal moved stage
 *                          → the org's "Deal won" recipes run now, not on the next 5 minute sweep
 *   task_created           a task was created from the CRM / WMS
 *                          → "When a task is created" automations, as if it was made here
 *
 * There is no job runner, so draining is lazy (after the unread-count poll, throttled per org)
 * plus an optional cron route (`/api/v1/integrations/events`, CRON_SECRET).
 *
 * A claim is a lease, the way Pulse and Ledger read their bridge inboxes: it sets claimed_until
 * five minutes ahead and bumps attempts, and processed_at is set only once the event was handled.
 * A drain never takes an event another drain holds. A handler that throws records its error and
 * holds the event back for a growing wait (30 seconds, then 1, 2 and 4 minutes), after which any
 * drain tries again; a drain that dies leaves the lease to run out, and then any drain takes the
 * event again. Only the drain that holds the lease may set that wait. An event that used its five
 * tries is left with its error. Each event is settled on its own, so one bad event never holds
 * back the others.
 *
 * Retries are safe: link automations and created task automations skip a rule that already ran
 * for the same dedupe key, the deal won recipes claim each won deal once, and the inbox notes for
 * an event and handler writes commit with the receipt only while this drain holds the lease.
 *
 * Every drain, from the cron, a CRM wake or a page load, runs only while Projects is at full access
 * for the org (LC-2); below full nothing is claimed, so the events stay pending and run once access
 * is back.
 */
import 'server-only';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { CRM_RECORD_NAME, isCrmLinkType } from '@kitstak/db/crm-viewer';
import { deliverSignal, deliverWorkflow, pendingSignalOrgs } from '@kitstak/events';
import { routes } from '@/lib/routes';
import { and, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { after } from 'next/server';
import { db } from '@/server/db';
import { integrationEvents, integrationLinks, projects, statuses, tasks } from '@/server/db/schema';
import { INTEGRATION_TARGET_LABELS, type IntegrationTargetType } from '@/lib/constants';
import { taskKey } from '@/lib/task-key';
import type { DomainContext } from '@/server/domain/_shared';
import {
  engineTaskFromSummary,
  runLinkStatusAutomations,
  type LinkStatusChange,
} from '@/server/domain/automation-sweep';
import { runAutomationsForEvents } from '@/server/domain/automations';
import { notify, type NotifyInput } from '@/server/domain/notifications';
import { selectTaskSummaries } from '@/server/domain/task-queries';
import { DEAL_WON_WAKE } from '@kitstak/pm-bridge/types';
import { jobMayRun } from '@kitstak/entitlements';
import { orgProjectsAccess } from '@/server/entitlements';
import { crmNameReaders } from './crm-viewer';
import { tableExists } from './detect';
import { failureReason } from './failure-reason';

const THROTTLE_MS = 15_000;

/** The background job rule of `@kitstak/entitlements` (LC-2) for the event drain. */
const drainMayRun = (orgId: string): Promise<boolean> =>
  jobMayRun({
    module: 'projects',
    orgId,
    job: 'integration event drain',
    readAccess: () => orgProjectsAccess(orgId),
  });

const BATCH = 100;
const MAX_ATTEMPTS = 5;
/** How long a claim holds an event. A drain that dies lets it run out; then the event is taken again. */
const LEASE_MINUTES = 5;
/**
 * After a failed try the event waits before the next one: 30 seconds, then 1, 2 and 4 minutes, so
 * its five tries span a few minutes of outage instead of a few drains.
 */
const RETRY_BASE_SECONDS = 30;
const RETENTION_DAYS = 90;
const lastDrain = new Map<string, number>();

type StatusChange = Pick<
  EventRow,
  'targetType' | 'targetId' | 'title' | 'beforeStatus' | 'afterStatus' | 'actorId' | 'source'
>;
type EventRow = typeof integrationEvents.$inferSelect;

const SOURCE_NAMES: Readonly<Record<string, string>> = {
  crm: 'CRM',
  wms: 'WMS',
  portal: 'Portal',
  projects: 'Projects',
};

/** Drains act for the org (rules run as automations), never as the request's user. */
function drainContext(ctx: DomainContext): DomainContext {
  return { ...ctx, orgRole: 'owner', actorKind: 'integration', userName: 'KitStak' };
}

interface Claim {
  readonly events: EventRow[];
  /** The lease this drain holds, as stored. Only the holder may give it back (`fail`). */
  readonly lease: string;
}

/**
 * Takes the org's waiting events that no other drain holds (oldest first): a lease of
 * LEASE_MINUTES and one more attempt. processed_at stays empty until `complete`.
 */
async function claim(orgId: string): Promise<Claim | null> {
  const result = await db.execute<{ id: string; lease: string }>(sql`
    update pm.integration_events e
       set claimed_until = now() + make_interval(mins => ${LEASE_MINUTES}), attempts = e.attempts + 1
     where e.id in (
       select id from pm.integration_events
        where org_id = ${orgId} and processed_at is null and attempts < ${MAX_ATTEMPTS}
          and (claimed_until is null or claimed_until < now())
        order by created_at limit ${BATCH} for update skip locked)
    returning e.id, e.claimed_until::text as lease`);
  const ids = result.rows.map((row) => row.id);
  const lease = result.rows[0]?.lease;
  if (ids.length === 0 || !lease) return null;
  const events = await db
    .select()
    .from(integrationEvents)
    .where(and(eq(integrationEvents.orgId, orgId), inArray(integrationEvents.id, ids)))
    .orderBy(integrationEvents.createdAt);
  return { events, lease };
}

class LeaseLost extends Error {}

function holdsLease(lease: string) {
  return and(
    sql`${integrationEvents.claimedUntil} = ${lease}::timestamptz`,
    sql`${integrationEvents.claimedUntil} > clock_timestamp()`,
  );
}

/**
 * Run the legacy handler in the same unit of work as its notes and receipt. A drain can lose
 * ownership while it runs. Roll back all writes in that case, including recipe claims.
 * Use wall time here because now() stays fixed at the start of a PostgreSQL transaction.
 */
async function complete(
  ctx: DomainContext,
  ids: readonly string[],
  lease: string,
  handle: () => Promise<NotifyInput[] | void>,
): Promise<boolean> {
  try {
    await runUnitOfWork(db, handle, {
      dryRun: false,
      beforeCommit: async (tx, notes) => {
        for (const note of notes ?? []) await notify(tx, ctx, note);
        const done = await tx
          .update(integrationEvents)
          .set({ processedAt: sql`clock_timestamp()`, claimedUntil: null, error: null })
          .where(
            and(
              eq(integrationEvents.orgId, ctx.orgId),
              inArray(integrationEvents.id, [...ids]),
              isNull(integrationEvents.processedAt),
              holdsLease(lease),
            ),
          )
          .returning({ id: integrationEvents.id });
        if (done.length !== ids.length) throw new LeaseLost();
      },
    });
    return true;
  } catch (error) {
    if (error instanceof LeaseLost) return false;
    throw error;
  }
}

/**
 * Keeps the failure category and holds the events back for a growing wait (RETRY_BASE_SECONDS, doubling per
 * try), after which any drain tries them again. Only while this drain still holds the lease: a
 * drain whose lease ran out and was taken over must not release its successor's claim.
 */
async function fail(
  ctx: DomainContext,
  ids: readonly string[],
  lease: string,
  reason: string,
): Promise<void> {
  await db
    .update(integrationEvents)
    .set({
      claimedUntil: sql`now() + make_interval(secs => ${RETRY_BASE_SECONDS} * power(2, greatest(${integrationEvents.attempts} - 1, 0)))`,
      error: reason,
    })
    .where(
      and(
        eq(integrationEvents.orgId, ctx.orgId),
        inArray(integrationEvents.id, [...ids]),
        isNull(integrationEvents.processedAt),
        holdsLease(lease),
      ),
    )
    .catch((settleError: unknown) =>
      console.error('[integrations] event not released', { reason: failureReason(settleError) }),
    );
}

/** A wake event from the CRM (queueDealWonCheck): run the deal won recipes, not link automations. */
export function isDealWonWake(event: Pick<EventRow, 'kind' | 'payload'>): boolean {
  return event.kind === 'record_status_changed' && event.payload.wake === DEAL_WON_WAKE;
}

/**
 * Runs the org's cross-app recipes now (they find and claim each won deal once). Same gate as the
 * sweep: a view only org gets no background writes.
 */
async function dealWonRecipes(ctx: DomainContext): Promise<void> {
  const { orgProjectsAccess } = await import('@/server/entitlements');
  if ((await orgProjectsAccess(ctx.orgId)) !== 'full') throw new Error('Recipes unavailable');
  const { runRecordTriggers } = await import('./record-triggers');
  await runRecordTriggers(ctx, { force: true, delivery: true });
}

/**
 * Runs the link automations of one status change and returns the inbox notes for it. The notes
 * are read first (before an automation moves a task) and written by `complete`, with the mark.
 */
async function statusChange(ctx: DomainContext, event: StatusChange): Promise<NotifyInput[]> {
  if (!event.targetType || !event.targetId) return [];
  const links = await db
    .select({ taskId: integrationLinks.taskId })
    .from(integrationLinks)
    .where(
      and(
        eq(integrationLinks.orgId, ctx.orgId),
        eq(integrationLinks.targetType, event.targetType as IntegrationTargetType),
        eq(integrationLinks.targetId, event.targetId),
        isNotNull(integrationLinks.taskId),
      ),
    );
  const taskIds = links.map((link) => link.taskId as string);
  const notes = await assigneeNotes(ctx, event, taskIds);
  const changes: LinkStatusChange[] = taskIds.map((taskId) => ({
    taskId,
    targetType: event.targetType as IntegrationTargetType,
    targetId: event.targetId as string,
    title: event.title,
    before: event.beforeStatus,
    after: event.afterStatus,
  }));
  if (changes.length) await runLinkStatusAutomations(ctx, changes);
  return notes;
}

/** "Acme renewal (CRM deal) moved to Won" for the assignees of open linked tasks. */
async function assigneeNotes(
  ctx: DomainContext,
  event: StatusChange,
  taskIds: readonly string[],
): Promise<NotifyInput[]> {
  if (taskIds.length === 0 || !event.afterStatus) return [];
  const rows = await db
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      assigneeId: tasks.assigneeId,
      projectId: tasks.projectId,
      key: projects.key,
      kind: projects.kind,
    })
    .from(tasks)
    .innerJoin(statuses, eq(statuses.id, tasks.statusId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        inArray(tasks.id, [...new Set(taskIds)]),
        isNull(tasks.deletedAt),
        isNotNull(tasks.assigneeId),
        sql`${statuses.category} not in ('done', 'cancelled')`,
      ),
    );
  const label = INTEGRATION_TARGET_LABELS[event.targetType as IntegrationTargetType] ?? 'Linked record';
  const name = event.title ?? label;
  const told = rows.filter((row) => row.assigneeId !== event.actorId);
  // A CRM record is named only to the assignees who may open it (F-199).
  const readers = isCrmLinkType(event.targetType ?? '')
    ? await crmNameReaders(
        ctx,
        event.targetId ?? '',
        told.flatMap((row) => row.assigneeId ?? []),
      )
    : null;
  return told.map((row) => {
    const shown = !readers || (row.assigneeId && readers.has(row.assigneeId)) ? name : CRM_RECORD_NAME;
    const key = taskKey(row.key, row.number);
    return {
      recipients: [row.assigneeId],
      kind: 'integration' as const,
      title: `${shown} moved to ${event.afterStatus}`.slice(0, 300),
      body: `${label} linked to ${key}: ${row.title}${event.beforeStatus ? ` · was ${event.beforeStatus}` : ''} · updated in ${SOURCE_NAMES[event.source] ?? 'another app'}`,
      url: routes.taskAny(row.kind, row.key, row.number),
      projectId: row.projectId,
      taskId: row.id,
    };
  });
}

async function createdTask(ctx: DomainContext, event: Pick<EventRow, 'taskId'>): Promise<void> {
  if (!event.taskId) return;
  const summaries = await selectTaskSummaries(and(eq(tasks.orgId, ctx.orgId), eq(tasks.id, event.taskId)));
  if (summaries.length === 0) return;
  await runAutomationsForEvents(
    ctx,
    summaries.map((summary) => ({
      type: 'task_created' as const,
      task: engineTaskFromSummary(summary),
      dedupeKey: `external-created:${summary.id}`,
    })),
  );
}

// Reuse the delivery connection for all domain writes so automations, notifications and
// the delivery receipt commit together, even with a pool of one connection.
async function drainSignals(ctx: DomainContext) {
  let count = 0;
  while (count < BATCH) {
    const result = await deliverSignal(
      db,
      ctx.orgId,
      'projects',
      () => drainMayRun(ctx.orgId),
      (tx, event) =>
        runUnitOfWork(
          tx as typeof db,
          async () => {
            if (event.tenantId !== ctx.orgId) throw new Error('Wrong workspace');
            switch (event.type) {
              case 'task.created.v1':
                return createdTask(ctx, { taskId: event.entityId });
              case 'deal.won_wake.v1':
                return dealWonRecipes(ctx);
              case 'crm_record.status_changed.v1':
              case 'warehouse_record.status_changed.v1': {
                const notes = await statusChange(ctx, {
                  targetType: event.payload.targetType as IntegrationTargetType,
                  targetId: event.entityId,
                  title: event.payload.title,
                  beforeStatus: event.payload.before,
                  afterStatus: event.payload.after,
                  actorId: event.actorId,
                  source: event.source,
                });
                for (const note of notes) await notify(db, ctx, note);
                return;
              }
              default:
                throw new Error('Unexpected Projects event');
            }
          },
          { dryRun: false, beforeCommit: async () => undefined },
        ),
    );
    if (result !== 'delivered') break;
    count++;
  }
  return count;
}

/**
 * Workflow events addressed to Projects (EVT-06). `inventory.received.v1` is answered by the
 * warehouse recipes (receipt discrepancy, count variance), the same run the warehouse feed starts.
 * A recipe claims a purchase order once in `pm.record_trigger_runs`, so the event, the feed and the
 * timed sweep make one task. The payload is not applied: quantities are reread from the warehouse.
 * One run answers every receipt that was waiting before it began.
 */
async function drainWorkflows(ctx: DomainContext) {
  let count = 0;
  while (count < BATCH) {
    const result = await deliverWorkflow(
      db,
      ctx.orgId,
      'inventory.received.v1',
      'projects',
      () => drainMayRun(ctx.orgId),
      (tx, event) =>
        runUnitOfWork(
          tx as typeof db,
          async () => {
            if (event.tenantId !== ctx.orgId) throw new Error('Wrong workspace');
            const { runRecordTriggers } = await import('./record-triggers');
            await runRecordTriggers(ctx, { force: true, delivery: true, wmsDelivery: true });
          },
          { dryRun: false, beforeCommit: async () => undefined },
        ),
      { fold: true },
    );
    if (result !== 'delivered') break;
    count++;
  }
  return count;
}

/**
 * Processes pending events for the org. Returns how many were handled. Never throws.
 * `force` skips the per-org throttle (cron, tests). Below full access, or when the access read
 * fails, nothing is claimed and 0 is returned (LC-2).
 */
export async function drainIntegrationEvents(
  ctx: DomainContext,
  options: { readonly force?: boolean } = {},
): Promise<number> {
  const now = Date.now();
  if (!options.force && now - (lastDrain.get(ctx.orgId) ?? 0) < THROTTLE_MS) return 0;
  lastDrain.set(ctx.orgId, now);
  if (lastDrain.size > 5000) lastDrain.clear();
  if (!(await drainMayRun(ctx.orgId))) return 0;
  const runCtx = drainContext(ctx);
  let handled = 0;
  try {
    handled += await drainSignals(runCtx);
    handled += await drainWorkflows(runCtx);
    if (!(await tableExists('pm.integration_events'))) return handled;
    for (let round = 0; round < 5; round += 1) {
      const claimed = await claim(ctx.orgId);
      if (!claimed) break;
      const { events: batch, lease } = claimed;
      let failed = false;
      for (const event of batch) {
        if (isDealWonWake(event)) continue;
        try {
          const done = await complete(runCtx, [event.id], lease, async () => {
            if (event.kind === 'record_status_changed') return statusChange(runCtx, event);
            if (event.kind === 'task_created') await createdTask(runCtx, event);
          });
          if (done) handled += 1;
        } catch (error) {
          const reason = failureReason(error);
          console.error('[integrations] event failed', { kind: event.kind, reason });
          failed = true;
          await fail(runCtx, [event.id], lease, reason);
        }
      }
      // Wake events only say "run the deal won recipes now": one run answers all of them.
      const wakes = batch.filter(isDealWonWake).map((event) => event.id);
      if (wakes.length) {
        try {
          if (await complete(runCtx, wakes, lease, () => dealWonRecipes(runCtx))) handled += wakes.length;
        } catch (error) {
          const reason = failureReason(error);
          console.error('[integrations] deal won wake failed', { reason });
          failed = true;
          await fail(runCtx, wakes, lease, reason);
        }
      }
      // Something failed: stop here and let the wait pass before anything is tried again.
      if (failed || batch.length < BATCH) break;
    }
    if (handled > 0) {
      await db.execute(
        sql`delete from pm.integration_events where org_id = ${ctx.orgId} and processed_at < now() - make_interval(days => ${RETENTION_DAYS})`,
      );
    }
  } catch (error) {
    console.error('[integrations] event drain failed', { reason: failureReason(error) });
  }
  return handled;
}

/** Waiting events a drain may take now: not handled, tries left, and no live lease. */
function claimable() {
  return and(
    isNull(integrationEvents.processedAt),
    sql`${integrationEvents.attempts} < ${MAX_ATTEMPTS}`,
    sql`(${integrationEvents.claimedUntil} is null or ${integrationEvents.claimedUntil} < now())`,
  );
}

/** Cheap check + drain after the current response (unread-count poll, page loads). */
export function scheduleIntegrationEvents(ctx: DomainContext): void {
  if (Date.now() - (lastDrain.get(ctx.orgId) ?? 0) < THROTTLE_MS) return;
  const run = async () => {
    try {
      await drainIntegrationEvents(ctx);
    } catch (error) {
      console.error('[integrations] event check failed', { reason: failureReason(error) });
    }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Candidate orgs read per query, and the most the cron looks at in one run. */
const ORG_PAGE = 200;
const MAX_ORGS_SCANNED = 5_000;

/**
 * Orgs with pending events that may drain now (cron route), at most `limit`. The orgs are walked
 * in id order and the ones below full access (or whose access cannot be read) are skipped without
 * taking a slot (LC-2): their events stay pending, and they never keep a full org waiting.
 */
export async function orgsWithPendingEvents(limit = 50): Promise<string[]> {
  const legacy = await tableExists('pm.integration_events');
  const chosen: string[] = [];
  let after: string | null = null;
  let scanned = 0;
  while (chosen.length < limit && scanned < MAX_ORGS_SCANNED) {
    const rows: { orgId: string }[] = legacy
      ? await db
          .selectDistinct({ orgId: integrationEvents.orgId })
          .from(integrationEvents)
          .where(and(claimable(), after ? gt(integrationEvents.orgId, after) : undefined))
          .orderBy(integrationEvents.orgId)
          .limit(ORG_PAGE)
      : [];
    {
      const core = await pendingSignalOrgs(db, 'projects', after, ORG_PAGE);
      const page = [...new Set([...core, ...rows.map((r) => r.orgId)])].sort().slice(0, ORG_PAGE);
      rows.splice(0, rows.length, ...page.map((orgId) => ({ orgId })));
    }
    for (const { orgId } of rows) {
      scanned += 1;
      if (await drainMayRun(orgId)) chosen.push(orgId);
      if (chosen.length >= limit) break;
    }
    if (rows.length < ORG_PAGE) break;
    after = rows[rows.length - 1]!.orgId;
  }
  return chosen;
}
