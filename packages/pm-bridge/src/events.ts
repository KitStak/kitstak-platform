/**
 * Automation hooks: CRM / WMS call these when a record changes in a way Projects cares about
 * (deal stage, order shipped…). The cached status on every link to the record is refreshed at
 * once (so chips in Projects are live), and when tasks are linked an event is queued in
 * core.event_outbox for Projects to turn into automation runs ("When the linked deal moves
 * to Won, mark this task done").
 *
 * Publish in the host transaction. An outbox failure must roll back the change.
 */
import { publishSignal } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { isUuid, pmAvailability, query, queryOne, storedLinkPath, type BridgeExecutor } from './executor';
import { type RecordStatusEvent } from './types';

const norm = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase();

export interface EmitResult {
  /** Links whose cached status/title were refreshed. */
  readonly linksUpdated: number;
  /** An automation event was queued (some task is linked and the status really changed). */
  readonly queued: boolean;
}

const NOTHING: EmitResult = { linksUpdated: 0, queued: false };

export async function emitRecordStatusChange(
  db: BridgeExecutor,
  event: RecordStatusEvent,
): Promise<EmitResult> {
  if (!isUuid(event.orgId) || !event.target.id) return NOTHING;
  const availability = await pmAvailability(db, true);
  if (!availability.installed) return NOTHING;
  // Own (nested) transaction: inside a host transaction this is a SAVEPOINT, so a failure here
  // propagates to the host transaction.
  return await db.transaction(async (tx) => {
    const links = await query<{ id: string; task_id: string | null; cached_status: string | null }>(
      tx,
      sql`select id, task_id, cached_status from pm.integration_links
             where org_id = ${event.orgId}::uuid and target_type = ${event.target.type} and target_id = ${event.target.id} order by id for update`,
    );
    if (links.length === 0) return NOTHING;
    const previous =
      event.previousStatus !== undefined
        ? event.previousStatus
        : (links.find(
            (link) => link.cached_status !== null && norm(link.cached_status) !== norm(event.status),
          )?.cached_status ??
          links.find((link) => link.cached_status !== null)?.cached_status ??
          null);
    const updated = await query<{ id: string }>(
      tx,
      sql`update pm.integration_links
               set cached_status = ${event.status},
                   cached_title = coalesce(${event.title ?? null}, cached_title),
                   cached_url = coalesce(${storedLinkPath(event.url)}, cached_url),
                   cached_at = now()
             where org_id = ${event.orgId}::uuid and target_type = ${event.target.type} and target_id = ${event.target.id}
             returning id`,
    );
    const hasTasks = links.some((link) => link.task_id !== null);
    if (!hasTasks || norm(previous) === norm(event.status)) {
      return { linksUpdated: updated.length, queued: false };
    }
    const id = await publishSignal(
      tx,
      event.orgId,
      event.source === 'crm' ? 'crm_record.status_changed.v1' : 'warehouse_record.status_changed.v1',
      event.target.id,
      {
        targetType: event.target.type,
        title: event.title ?? null,
        before: previous,
        after: event.status,
        url: event.url ?? null,
      },
      event.actorId && isUuid(event.actorId) ? event.actorId : null,
    );
    return { linksUpdated: updated.length, queued: id !== null };
  });
}

/**
 * A CRM deal moved stage: wake the org's "Deal won" recipes in Projects (fix list F-44, KS-26).
 * Projects used to find won deals only on its 5 minute sweep or "Check now"; this queues one
 * core.event_outbox row so its next event drain runs the recipes at once. Queued only when
 * the org has an enabled `crm_deal_won` recipe, and only as a wake signal: Projects still checks
 * the stage itself and runs each deal once. Its own SAVEPOINT inside a host
 * transaction, like `emitRecordStatusChange`.
 */
export async function queueDealWonCheck(
  db: BridgeExecutor,
  event: {
    readonly orgId: string;
    readonly dealId: string;
    readonly title?: string | null;
    readonly actorId?: string | null;
  },
): Promise<boolean> {
  if (!isUuid(event.orgId) || !isUuid(event.dealId)) return false;
  if (!(await pmAvailability(db, true)).installed) return false;
  return await db.transaction(async (tx) => {
    const recipe = await queryOne<{ ok: boolean }>(
      tx,
      sql`select (to_regclass('pm.record_triggers') is not null) as ok`,
    );
    if (recipe?.ok !== true) return false;
    const enabled = await queryOne<{ id: string }>(
      tx,
      sql`select id from pm.record_triggers
             where org_id = ${event.orgId}::uuid and kind = 'crm_deal_won' and enabled and deleted_at is null limit 1`,
    );
    if (!enabled) return false;
    const id = await publishSignal(
      tx,
      event.orgId,
      'deal.won_wake.v1',
      event.dealId,
      { title: event.title ?? null },
      event.actorId && isUuid(event.actorId) ? event.actorId : null,
    );
    return id !== null;
  });
}

/** Org id for a slug (WMS is single-tenant and belongs to the platform org). */
export async function orgIdForSlug(db: BridgeExecutor, slug: string): Promise<string | null> {
  try {
    const row = await queryOne<{ id: string }>(
      db,
      sql`select id from core.organization where slug = ${slug} limit 1`,
    );
    return row?.id ?? null;
  } catch {
    return null;
  }
}
