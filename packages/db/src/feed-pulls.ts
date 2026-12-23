import { acceptsFeed, feedSources } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import { queryRows, type Executor } from './programs/executor';

// These destinations own real reconciliation workers. Portal must never acknowledge them.
// Tables outside this list describe synchronous commands or views, not deferred actions.
export const pullFlows = {
  projects: { wms: ['10'] },
  pulse: { crew: ['26'], wms: ['12'], ledger: ['30'] },
  ledger: { projects: ['20'] },
  crew: { projects: ['21'], wms: ['16'], crm: ['05'], pulse: ['23'] },
  crm: { ledger: ['32'] },
} as const;
export const pulls = Object.entries(pullFlows).flatMap(([consumer, sources]) =>
  Object.entries(sources).map(([source, flows]) => {
    const kind = `${source}_feed.invalidated.v1`;
    const contract = feedSources[kind as keyof typeof feedSources];
    const tables = Object.entries<{ consumers: readonly string[]; flows: readonly string[] }>(contract.tables)
      .filter(
        ([, route]) =>
          route.consumers.some((c) => c === consumer) &&
          route.flows.some((flow) => (flows as readonly string[]).includes(flow)),
      )
      .map(([name]) => name);
    if (!tables.length) throw Error('Missing feed route');
    return { kind, consumer, source, tables };
  }),
);
export const pullFilter = pulls.map(({ kind, consumer, tables }) => ({ kind, consumer, tables }));
// Scheduler discovery only. Restrict this projection to IDs and derive the table
// filter from the same contract as runFeedPull.
export function pendingCrmLedgerWorkspaces() {
  const route = pulls.find((r) => r.consumer === 'crm' && r.source === 'ledger');
  if (!route) throw Error('Missing CRM Ledger route');
  return sql`select distinct d.org_id::text as org_id from core.event_deliveries d join core.event_outbox e
   on (d.org_id,d.event_id)=(e.org_id,e.id)
   where d.consumer=${route.consumer} and e.source=${route.source} and e.kind=${route.kind}
   and e.body#>>'{payload,table}' in (${sql.join(
     route.tables.map((t) => sql`${t}`),
     sql`,`,
   )})
   and d.processed_at is null and d.parked_at is null and d.available_at<=now()`;
}

// A five minute lease avoids holding a second connection during an app's idempotent
// reconciliation. A concurrent source write cannot be acknowledged by an older scan.
// The claim counts the try, so a worker that dies before it settles has used one (F-154). A settle
// gives its try back unless the pull failed. A delivery whose five tries are used is parked, not run.
export async function runFeedPull(
  db: Pick<Executor, 'execute'>,
  org: string,
  consumer: keyof typeof pullFlows,
  source: string,
  run: () => Promise<'ok' | 'failed' | 'skipped'>,
): Promise<boolean> {
  const route = pulls.find((r) => r.consumer === consumer && r.source === source);
  if (!route) return false;
  const taken = await queryRows<{
    id: string;
    entity_id: string;
    body: unknown;
    lease: string;
    parked: boolean;
  }>(
    db,
    sql`
 with batch as (
 select d.event_id,e.body,e.entity_id from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and e.source=${source} and e.kind=${route.kind}
 and e.body#>>'{payload,table}' in (${sql.join(
   route.tables.map((t) => sql`${t}`),
   sql`,`,
 )})
 and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 order by d.available_at,e.sequence_no limit 500 for update of d skip locked)
 update core.event_deliveries d set
 attempts=case when d.attempts>=5 then d.attempts else d.attempts+1 end,
 parked_at=case when d.attempts>=5 then now() end,
 reason=case when d.attempts>=5 then 'handler_failed' else d.reason end,
 available_at=case when d.attempts>=5 then d.available_at else clock_timestamp()+interval '5 minutes' end
 from batch b where d.org_id=${org}::uuid and d.event_id=b.event_id and d.consumer=${consumer}
 returning d.event_id id,b.entity_id,b.body,d.available_at::text lease,d.parked_at is not null parked`,
  );
  const claimed = taken.filter((r) => !r.parked);
  if (!claimed.length) return false;
  const receipts = claimed.map(({ id, body, entity_id, lease }) => ({
    id,
    lease,
    valid: entity_id === org && acceptsFeed(route.kind, source, consumer, body, org, id),
  }));
  let status: 'ok' | 'failed' | 'skipped' = 'skipped';
  const valid = receipts.some((r) => r.valid);
  if (valid) {
    try {
      status = await run();
    } catch {
      status = 'failed';
    }
  }
  await db.execute(sql`
 update core.event_deliveries d set
 attempts=case when r.valid and ${status}='failed' then d.attempts else greatest(0,d.attempts-1) end,
 processed_at=case when r.valid and ${status}='ok' then now() end,
 parked_at=case when not r.valid or (${status}='failed' and d.attempts>=5) then now() end,
 reason=case when not r.valid then 'invalid_contract' when ${status}='failed' then 'handler_failed' end,
 available_at=now()+make_interval(secs=>30*power(2,least(4,greatest(0,d.attempts-1))))
 from jsonb_to_recordset(${JSON.stringify(receipts)}::jsonb) r(id uuid,lease timestamptz,valid boolean)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and d.event_id=r.id and d.available_at=r.lease
 and d.parked_at is null and d.processed_at is null`);
  return valid;
}
