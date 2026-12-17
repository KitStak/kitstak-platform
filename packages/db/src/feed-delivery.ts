import { pullFilter } from './feed-pulls';
import type { PoolClient } from 'pg';
import { acceptsFeed, feedSources } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { queryRows, type Executor } from './programs/executor';

// This consumer projects freshness in the operator console. A receipt is never a
// claim that a downstream business command ran or a user viewed the source.
export const feedRoute = sql.join(
  Object.entries(feedSources).map(([kind, c]) => {
    const destinations = [...new Set(Object.values(c.tables).flatMap((t) => [...t.consumers]))];
    return sql`(e.kind=${kind} and e.source=${c.source} and d.consumer in (${sql.join(
      destinations.map((x) => sql`${x}`),
      sql`,`,
    )}))`;
  }),
  sql` or `,
);

export function feedActivity(db: Executor, actor: DirectoryActor) {
  return db.transaction(async (tx) => {
    await authorizeDirectory(tx, actor);
    return queryRows<{ source: string; consumer: string; updated: string }>(
      tx,
      sql`
select e.source,d.consumer,max(e.created_at at time zone 'UTC')::timestamp(0)::text updated
from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
where d.org_id=${actor.orgId} and d.processed_at is not null and (${feedRoute})
group by e.source,d.consumer order by updated desc limit 12`,
    );
  });
}

const kinds = Object.keys(feedSources);
// Call in a dedicated tenant transaction. Lock through validation and acknowledgment.
export async function consumeFeeds(client: Pick<PoolClient, 'query'>, org: string) {
  const { rows } = await client.query<{
    id: string;
    body: unknown;
    kind: string;
    consumer: string;
    source: string;
    entity_id: string;
  }>(
    `
select e.id,e.kind,e.source,e.entity_id,e.body,d.consumer from core.event_deliveries d
join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
where d.org_id=$1 and e.kind=any($2::text[]) and d.processed_at is null
and d.parked_at is null and d.available_at<=now()
and not exists(select from jsonb_to_recordset($3::jsonb) r(kind text,consumer text,tables text[])
 where r.kind=e.kind and r.consumer=d.consumer and e.body#>>'{payload,table}'=any(r.tables))
order by d.available_at,e.sequence_no,d.consumer limit 500 for update of d skip locked`,
    [org, kinds, JSON.stringify(pullFilter)],
  );
  if (!rows.length) return 0;
  const receipts = rows.map((r) => ({
    id: r.id,
    consumer: r.consumer,
    ok: r.entity_id === org && acceptsFeed(r.kind, r.source, r.consumer, r.body, org, r.id),
  }));
  await client.query('savepoint feed_batch');
  try {
    await client.query(
      `update core.event_deliveries d
 set processed_at=case when batch.ok then now() end,
 parked_at=case when not batch.ok then now() end,
 reason=case when not batch.ok then 'invalid_contract' end
 from jsonb_to_recordset($2::jsonb) batch(id uuid,consumer text,ok boolean)
 where d.org_id=$1 and d.event_id=batch.id and d.consumer=batch.consumer`,
      [org, JSON.stringify(receipts)],
    );
  } catch {
    await client.query('rollback to savepoint feed_batch');
    await client.query(
      `update core.event_deliveries d set attempts=attempts+1,reason='handler_failed',
 parked_at=case when attempts>=4 then now() end,
 available_at=now()+make_interval(secs=>30*power(2,least(4,attempts)))
 from jsonb_to_recordset($2::jsonb) batch(id uuid,consumer text)
 where d.org_id=$1 and d.event_id=batch.id and d.consumer=batch.consumer`,
      [org, JSON.stringify(receipts)],
    );
    return 0;
  }
  return receipts.filter((r) => r.ok).length;
}
