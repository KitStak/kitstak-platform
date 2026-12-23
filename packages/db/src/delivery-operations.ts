import { PARKED_LIMIT, type inboxRecovery } from './inbox-recovery';
export { inboxRecovery } from './inbox-recovery';
import { feedRoute } from './feed-delivery';
export { feedActivity, consumeFeeds } from './feed-delivery';
import { sql } from 'drizzle-orm';
import { workflowContracts, signalContracts } from '@kitstak/contracts';
import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { queryRows, type Executor } from './programs/executor';

const ledgerEvent = sql`((e.source='wms' and e.kind ~ '^warehouse_bill[.](sent|approved|moved_to_draft|recalculated|renumbered|canceled|deleted|exported)[.]v1$') or (e.source='crm' and e.kind='quote.approved.v1'))`;
const workflowRoute = sql.join(
  Object.entries({ ...workflowContracts, ...signalContracts }).map(
    ([kind, contract]) =>
      sql`(e.source=${contract.source} and e.kind=${kind} and d.consumer in (${sql.join(
        contract.consumers.map((c) => sql`${c}`),
        sql`, `,
      )}))`,
  ),
  sql` or `,
);
const recoverable = sql`((${ledgerEvent} and d.consumer='ledger') or (${workflowRoute}) or (${feedRoute}))`;
export function failedDeliveries(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryRows<{
      id: string;
      kind: string;
      consumer: string;
      attempts: number;
      reason: string;
      parked: string;
    }>(
      tx,
      sql`
select e.id,e.kind,d.consumer,d.attempts,d.reason,d.parked_at::text parked from core.event_outbox e
join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
where e.org_id=${actor.orgId} and ${recoverable}
and d.parked_at is not null and d.processed_at is null
order by d.parked_at,e.id,d.consumer`,
    );
  });
}
export interface ParkedDelivery {
  readonly id: string;
  readonly kind: string;
  readonly attempts: number;
  /** `handler_failed` can be retried. Anything else can only be dismissed. */
  readonly reason: string;
  /** When it parked. For a row of an older inbox, when its note was written. */
  readonly since: string;
}
/**
 * What waits for a person in one app: its own parked deliveries and, for an app with an older inbox,
 * the parked rows of that inbox. The same rows Portal lists for the app, read only and with no
 * payload. The app checks the person and scopes the connection. Retry and Dismiss stay in Portal.
 */
export async function parkedDeliveries(
  db: Pick<Executor, 'execute'>,
  orgId: string,
  app: string,
  inbox?: Pick<ReturnType<typeof inboxRecovery>, 'parked'>,
): Promise<{ rows: ParkedDelivery[]; more: boolean }> {
  const events = await queryRows<ParkedDelivery>(
    db,
    sql`
select e.id::text id,e.kind,d.attempts,coalesce(d.reason,'unknown') reason,d.parked_at::text since from core.event_outbox e
join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
where e.org_id=${orgId}::uuid and d.consumer=${app} and ${recoverable}
and d.parked_at is not null and d.processed_at is null
order by d.parked_at,e.id limit ${PARKED_LIMIT + 1}`,
  );
  const older = inbox ? await inbox.parked(db, orgId) : [];
  const rows = [...events, ...older.map((row) => ({ ...row, reason: 'handler_failed' }))].sort(
    (a, b) => Date.parse(a.since) - Date.parse(b.since),
  );
  return { rows: rows.slice(0, PARKED_LIMIT), more: rows.length > PARKED_LIMIT };
}
/** Accept a specific failure generation once. Requeue only, never execute a handler as an operator. */
export function recoverDelivery(
  db: Executor,
  actor: DirectoryActor,
  id: string,
  parked: string,
  consumer: string,
) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return (
      (
        await queryRows(
          tx,
          sql`with failed as (
select d.org_id,d.event_id,d.consumer,d.attempts,d.reason from core.event_deliveries d join core.event_outbox e
on (e.org_id,e.id)=(d.org_id,d.event_id)
where d.org_id=${actor.orgId} and d.event_id=${id}::uuid and ${recoverable} and d.consumer=${consumer}
and d.parked_at=${parked}::timestamptz and d.processed_at is null and d.reason='handler_failed' for update of d
), reset as (
update core.event_deliveries d set attempts=0,available_at=now(),parked_at=null,reason=null from failed f
where d.event_id=f.event_id and d.org_id=f.org_id and d.consumer=f.consumer
returning f.org_id,f.event_id,f.consumer,f.attempts,f.reason)
insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
select org_id,event_id,consumer,${actor.userId},attempts,reason from reset returning id`,
        )
      ).length === 1
    );
  });
}
/**
 * Close one parked delivery without running it, whatever parked it. The receipt reads `dismissed`
 * and is done, and the record of who did it keeps the reason it was parked for.
 */
export function dismissDelivery(
  db: Executor,
  actor: DirectoryActor,
  id: string,
  parked: string,
  consumer: string,
) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return (
      (
        await queryRows(
          tx,
          sql`with failed as (
select d.org_id,d.event_id,d.consumer,d.attempts,d.reason from core.event_deliveries d join core.event_outbox e
on (e.org_id,e.id)=(d.org_id,d.event_id)
where d.org_id=${actor.orgId} and d.event_id=${id}::uuid and ${recoverable} and d.consumer=${consumer}
and d.parked_at=${parked}::timestamptz and d.processed_at is null for update of d
), closed as (
update core.event_deliveries d set processed_at=now(),parked_at=null,reason='dismissed' from failed f
where d.event_id=f.event_id and d.org_id=f.org_id and d.consumer=f.consumer
returning f.org_id,f.event_id,f.consumer,f.attempts,f.reason)
insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
select org_id,event_id,consumer,${actor.userId},attempts,'dismissed:'||coalesce(reason,'unknown') from closed returning id`,
        )
      ).length === 1
    );
  });
}
/**
 * The 30 day limit on parked deliveries (D9). A delivery parked longer is closed, never deleted:
 * the receipt reads `expired`, and the recovery record keeps why it parked and names no person.
 */
export const expireParkedSql = `with old as (
select d.org_id,d.event_id,d.consumer,d.attempts,d.reason from core.event_deliveries d
where d.org_id=$1 and d.parked_at<now()-interval '30 days' and d.processed_at is null
order by d.parked_at limit 100 for update skip locked),
closed as (
update core.event_deliveries d set processed_at=now(),parked_at=null,reason='expired' from old o
where d.org_id=o.org_id and d.event_id=o.event_id and d.consumer=o.consumer
returning o.org_id,o.event_id,o.consumer,o.attempts,o.reason)
insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
select org_id,event_id,consumer,null,attempts,'expired:'||coalesce(reason,'unknown') from closed`;
// Closed transport records only. Business documents have independent retention rules.
export const expireBillsSql = `with eligible as (
select e.id from core.event_outbox e where e.org_id=$1 and e.source='wms'
and e.kind ~ '^warehouse_bill[.](sent|approved|moved_to_draft|recalculated|renumbered|canceled|deleted|exported)[.]v1$'
and exists (select from core.event_deliveries d where d.org_id=e.org_id and d.event_id=e.id and d.consumer='ledger')
and not exists(select from core.event_deliveries d where d.org_id=e.org_id and d.event_id=e.id
and (d.processed_at is null or d.processed_at >= now()-interval '90 days'))
order by e.sequence_no limit 100 for update skip locked)
delete from core.event_outbox e using eligible where e.id=eligible.id and e.org_id=$1`;
export const expireQuotesSql = `with eligible as (
select e.id from core.event_outbox e where e.org_id=$1 and e.source='crm' and e.kind='quote.approved.v1'
and exists (select from core.event_deliveries d where d.org_id=e.org_id and d.event_id=e.id and d.consumer='ledger')
and not exists(select from core.event_deliveries d where d.org_id=e.org_id and d.event_id=e.id
and (d.processed_at is null or d.processed_at >= now()-interval '90 days'))
order by e.sequence_no limit 100 for update skip locked)
delete from core.event_outbox e using eligible where e.id=eligible.id and e.org_id=$1`;
export const expireRecoveriesSql = `delete from core.event_recoveries where org_id=$1 and id in (
select id from core.event_recoveries where org_id=$1 and recovered_at<now()-interval '365 days'
order by recovered_at limit 100 for update skip locked)`;

/** Pending work is distinct from parked failures. Never select a payload or customer ID. */
export function pendingDeliveries(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryRows<{ source: string; consumer: string; waiting: number; delayed: number }>(
      tx,
      sql`
 select e.source,d.consumer,count(*) filter(where d.available_at<=now())::int waiting,
 count(*) filter(where d.available_at>now())::int delayed
 from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
 where e.org_id=${actor.orgId} and ${recoverable}
 and d.parked_at is null and d.processed_at is null group by e.source,d.consumer order by e.source,d.consumer`,
    );
  });
}
