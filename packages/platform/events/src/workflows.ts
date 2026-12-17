import { workflowContracts as contracts } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './index';

type Kind = keyof typeof contracts;
type Event<K extends Kind> = ReturnType<(typeof contracts)[K]['schema']['parse']>;
type Consumer<K extends Kind> = (typeof contracts)[K]['consumers'][number];

function rows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && 'rows' in value && Array.isArray(value.rows)) return value.rows;
  throw new Error('Unsupported workflow result');
}

/** Publish inside the authorized source transaction. Retries must supply the original envelope. */
export async function publishWorkflow(
  tx: Pick<Executor, 'execute'>,
  org: string,
  source: string,
  event: Event<Kind>,
) {
  if (!Object.hasOwn(contracts, event.type)) throw new Error('Unknown workflow');
  const contract = contracts[event.type];
  const e = contract.schema.parse(event);
  if (e.tenantId !== org || source !== contract.source) throw new Error('Wrong workflow scope');
  const body = JSON.stringify(e);
  const inserted = rows(
    await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'workflow:' + org + ':' + e.type + ':' + e.entityId},0))
 ), saved as (
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 select ${e.eventId}::uuid,${org}::uuid,${e.type},${source},${e.entityId},${body}::jsonb from locked
 on conflict(id) do nothing returning id,org_id)
 insert into core.event_deliveries(org_id,event_id,consumer)
 select org_id,id,consumer from saved cross join unnest(array[${sql.join(
   contract.consumers.map((c) => sql`${c}`),
   sql`,`,
 )}]::text[]) as destinations(consumer)
 returning consumer`),
  );
  if (inserted.length === contract.consumers.length) return 'published';
  if (
    inserted.length === 0 &&
    rows(
      await tx.execute(sql`select id from core.event_outbox
 where id=${e.eventId}::uuid and org_id=${org}::uuid and source=${source}
 and kind=${e.type} and entity_id=${e.entityId} and body=${body}::jsonb`),
    ).length === 1
  )
    return 'duplicate';
  throw new Error('Conflicting workflow receipt');
}

/** Only transactional database effects belong in handle. Each consumer owns its own lease. */
export async function deliverWorkflow<K extends Kind>(
  db: Executor,
  org: string,
  kind: K,
  consumer: Consumer<K>,
  permit: () => Promise<boolean>,
  handle: (tx: Executor, event: Event<K>) => Promise<void>,
) {
  if (!Object.hasOwn(contracts, kind) || !contracts[kind].consumers.some((c) => c === consumer))
    throw new Error('Invalid workflow route');
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const contract = contracts[kind];
    const [row] = rows(
      await tx.execute(sql`select e.id,e.body,e.entity_id,d.attempts
 from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and e.source=${contract.source} and e.kind=${kind}
 and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 and not exists(select from core.event_outbox older join core.event_deliveries prev
 on (older.org_id,older.id)=(prev.org_id,prev.event_id)
 where older.org_id=e.org_id and older.kind=e.kind and older.source=e.source and older.entity_id=e.entity_id
 and prev.consumer=d.consumer and prev.processed_at is null and older.sequence_no<e.sequence_no)
 order by d.available_at,e.sequence_no limit 1 for update of d skip locked`),
    );
    if (!row) return 'empty';
    const key = sql`org_id=${org}::uuid and event_id=${String(row.id)}::uuid and consumer=${consumer}`;
    const parsed = contract.schema.safeParse(row.body);
    if (
      !parsed.success ||
      parsed.data.tenantId !== org ||
      parsed.data.eventId !== row.id ||
      parsed.data.entityId !== row.entity_id
    ) {
      await tx.execute(
        sql`update core.event_deliveries set parked_at=now(),reason='invalid_contract' where ${key}`,
      );
      return 'parked';
    }
    try {
      await tx.transaction((inner) => handle(inner, parsed.data as Event<K>));
    } catch {
      const attempts = Number(row.attempts) + 1;
      await tx.execute(sql`update core.event_deliveries set attempts=${attempts},reason='handler_failed',
 parked_at=case when ${attempts}::int>=5 then now() end,
 available_at=now()+make_interval(secs=>${30 * 2 ** Math.min(attempts - 1, 4)}::int) where ${key}`);
      return attempts >= 5 ? 'parked' : 'retry';
    }
    await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null where ${key}`);
    return 'delivered';
  });
}

/** An authorized person accepts a won-deal handoff. The synchronous consumer is
 * the versioned WMS request, never a shipment. Record only the destination that
 * accepted it and use the request ID for retry identity. Caller owns the transaction. */
export async function acceptWonDeal<T extends { id: string; issued: boolean }>(
  tx: Pick<Executor, 'execute'>,
  who: { orgId: string; userId: string },
  input: { dealId: string; boardId: string; customerId: string },
  issue: (payload: typeof input) => Promise<T | null | undefined>,
) {
  const contract = contracts['deal.won.v1'];
  const request = await issue(input);
  if (!request?.issued) return request;
  const event = contract.schema.parse({
    type: 'deal.won.v1',
    source: contract.source,
    eventId: request.id,
    entityId: input.dealId,
    actorId: who.userId,
    tenantId: who.orgId,
    entityType: 'deal',
    entityVersion: null,
    occurredAt: new Date().toISOString(),
    payload: input,
  });
  const consumer: Consumer<'deal.won.v1'> = 'wms';
  const result = rows(
    await tx.execute(sql`with saved as (
    insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
    values (${event.eventId},${event.tenantId},${event.type},${event.source},${event.entityId},${JSON.stringify(event)}::jsonb)
    returning id,org_id)
    insert into core.event_deliveries(org_id,event_id,consumer,processed_at)
    select org_id,id,${consumer},now() from saved returning event_id`),
  );
  if (result.length !== 1 || result[0]?.event_id !== event.eventId)
    throw Error('Missing shipment request receipt');
  return request;
}
