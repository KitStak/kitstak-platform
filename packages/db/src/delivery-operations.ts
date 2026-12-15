import { sql } from 'drizzle-orm';
import { workflowContracts } from '@kitstak/contracts';
import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { queryRows, type Executor } from './programs/executor';

const ledgerEvent = sql`((e.source='wms' and e.kind ~ '^warehouse_bill[.](sent|approved|moved_to_draft|recalculated|renumbered|canceled|deleted|exported)[.]v1$') or (e.source='crm' and e.kind='quote.approved.v1'))`;
const workflowRoute = sql.join(
  Object.entries(workflowContracts).map(
    ([kind, contract]) =>
      sql`(e.source=${contract.source} and e.kind=${kind} and d.consumer in (${sql.join(
        contract.consumers.map((c) => sql`${c}`),
        sql`, `,
      )}))`,
  ),
  sql` or `,
);
const recoverable = sql`((${ledgerEvent} and d.consumer='ledger') or (${workflowRoute}))`;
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
// Closed transport records only. Business documents have independent retention rules.
export const workflowDestinations = JSON.stringify(
  Object.entries(workflowContracts).map(([kind, { source, consumers }]) => ({ kind, source, consumers })),
);
// Require the exact consumer set. A missing, extra, pending, parked or recent
// destination keeps the whole envelope available for investigation.
export const expireWorkflowsSql = `with eligible as (
 select e.id from core.event_outbox e
 join jsonb_to_recordset($2::jsonb) r(kind text,source text,consumers text[])
 on r.kind=e.kind and r.source=e.source
 where e.org_id=$1 and e.created_at < now()-interval '90 days'
 and cardinality(r.consumers)>0
 and (select count(*)=cardinality(r.consumers) and bool_and(d.consumer=any(r.consumers)
 and d.parked_at is null and d.processed_at is not null and d.processed_at < now()-interval '90 days')
 from core.event_deliveries d where d.org_id=e.org_id and d.event_id=e.id)
 order by e.sequence_no limit 100 for update of e skip locked)
 delete from core.event_outbox e using eligible where e.id=eligible.id and e.org_id=$1`;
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
export function pendingLedger(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryRows<{ source: 'wms' | 'crm'; waiting: number; delayed: number }>(
      tx,
      sql`
 select e.source,count(*) filter(where d.available_at<=now())::int waiting,
 count(*) filter(where d.available_at>now())::int delayed
 from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
 where e.org_id=${actor.orgId} and ${ledgerEvent} and d.consumer='ledger'
 and d.parked_at is null and d.processed_at is null group by e.source order by e.source`,
    );
  });
}
