import { randomUUID } from 'node:crypto';
import { workflowContracts as contracts, workflowRoutes } from '@kitstak/contracts';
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

const routes: { readonly [kind: string]: readonly string[] | undefined } = workflowRoutes;
// D5. A held delivery keeps the time its hold began in available_at (see reconcileSignalAccess).
const expiredHold = sql`(d.reason is not distinct from 'access_held' and d.available_at<=now()-interval '30 days')`;

/** Publish inside the authorized source transaction. Retries must supply the original envelope.
 * Only live routes are written, and only for destinations the workspace is entitled to (D5), so
 * nothing accumulates for an app the workspace does not have. The insert fails closed (D6). */
export async function publishWorkflow(
  tx: Pick<Executor, 'execute'>,
  org: string,
  source: string,
  event: Event<Kind>,
): Promise<'published' | 'duplicate' | 'skipped'> {
  if (!Object.hasOwn(contracts, event.type)) throw new Error('Unknown workflow');
  const contract = contracts[event.type];
  const live = routes[event.type] ?? [];
  if (!live.length) throw new Error('Workflow route is not live');
  const e = contract.schema.parse(event);
  if (e.tenantId !== org || source !== contract.source) throw new Error('Wrong workflow scope');
  const body = JSON.stringify(e);
  // Separate statements in the caller's transaction: a restricted publisher's delivery policy
  // checks that the event it points at is its own, and it can only see that row once it is
  // written. Nothing is read back from a delivery, which belongs to the consumer.
  const targets = rows(
    await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'workflow:' + org + ':' + e.type + ':' + e.entityId},0))
 )
 select distinct n.module from locked, core.entitlements n
 where n.org_id=${org}::uuid and n.revoked_at is null and n.module in (${sql.join(
   live.map((c) => sql`${c}`),
   sql`,`,
 )})`),
  )
    .map((row) => String(row.module))
    .filter((module) => live.includes(module));
  const saved = targets.length
    ? rows(
        await tx.execute(sql`insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 values(${e.eventId}::uuid,${org}::uuid,${e.type},${source},${e.entityId},${body}::jsonb)
 on conflict(id) do nothing returning id`),
      )
    : [];
  if (saved.length) {
    await tx.execute(sql`insert into core.event_deliveries(org_id,event_id,consumer)
 select ${org}::uuid,${e.eventId}::uuid,destinations.consumer from unnest(array[${sql.join(
   targets.map((c) => sql`${c}`),
   sql`,`,
 )}]::text[]) as destinations(consumer)`);
    return 'published';
  }
  const [existing] = rows(
    await tx.execute(sql`select org_id=${org}::uuid and source=${source} and kind=${e.type}
 and entity_id=${e.entityId} and body=${body}::jsonb as same from core.event_outbox where id=${e.eventId}::uuid`),
  );
  if (!existing) return 'skipped';
  if (existing.same === true) return 'duplicate';
  throw new Error('Conflicting workflow receipt');
}

/** What a source transaction calls. It builds the envelope and checks the contract first: a record
 * that does not fit publishes nothing ('invalid') and the business change still commits, with the
 * consumer's timed pull as the net. Only the outbox insert fails closed (D6). */
export async function publishFact<K extends Kind>(
  tx: Pick<Executor, 'execute'>,
  org: string,
  kind: K,
  fact: {
    actorId: string | null;
    entityId: string;
    entityVersion: number | null;
    payload: Event<K>['payload'];
  },
): Promise<'published' | 'duplicate' | 'skipped' | 'invalid'> {
  const contract = contracts[kind];
  const event = contract.schema.safeParse({
    ...fact,
    type: kind,
    source: contract.source,
    eventId: randomUUID(),
    tenantId: org,
    entityType: kind.split('.')[0],
    occurredAt: new Date().toISOString(),
  });
  if (!event.success) return 'invalid';
  return publishWorkflow(tx, org, contract.source, event.data as Event<Kind>);
}

/** Only transactional database effects belong in handle. Each consumer owns its own lease: the
 * row lock, which the database releases with the handler's work if the worker is lost.
 * `fold` is for a handler that rereads current facts instead of applying the payload: the valid,
 * ready deliveries of the same kind locked before the reread close with the first one. A change
 * committed during the reread stays pending. */
export async function deliverWorkflow<K extends Kind>(
  db: Executor,
  org: string,
  kind: K,
  consumer: Consumer<K>,
  permit: () => Promise<boolean>,
  handle: (tx: Executor, event: Event<K>) => Promise<void>,
  options: { fold?: boolean } = {},
) {
  if (!Object.hasOwn(contracts, kind) || !routes[kind]?.includes(consumer))
    throw new Error('Invalid workflow route');
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const contract = contracts[kind];
    const [row] = rows(
      await tx.execute(sql`select e.id,e.body,e.entity_id,e.sequence_no,d.attempts
 from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and e.source=${contract.source} and e.kind=${kind}
 and d.processed_at is null and d.parked_at is null and d.available_at<=now() and not ${expiredHold}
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
    const ids = [parsed.data.eventId];
    if (options.fold) {
      const next = rows(
        await tx.execute(sql`select e.id,e.body,e.entity_id
 from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and e.source=${contract.source} and e.kind=${kind}
 and d.processed_at is null and d.parked_at is null and d.available_at<=now() and not ${expiredHold}
 and e.sequence_no>${String(row.sequence_no)}::bigint
 order by e.sequence_no limit 499 for update of d skip locked`),
      );
      for (const item of next) {
        const other = contract.schema.safeParse(item.body);
        // An invalid body is left for its own turn, where it is parked.
        if (
          other.success &&
          other.data.tenantId === org &&
          other.data.eventId === item.id &&
          other.data.entityId === item.entity_id
        )
          ids.push(other.data.eventId);
      }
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
    await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null
 where org_id=${org}::uuid and consumer=${consumer} and event_id in (${sql.join(
   ids.map((id) => sql`${id}::uuid`),
   sql`,`,
 )})`);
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
