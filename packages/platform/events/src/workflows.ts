import { workflowContracts as contracts } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './index';

type Kind = keyof typeof contracts;
type Event<K extends Kind> = ReturnType<(typeof contracts)[K]['schema']['parse']>;
type Consumer<K extends Kind> = (typeof contracts)[K]['consumers'][number];

type LedgerNotice = { [K in Kind]: 'ledger' extends Consumer<K> ? K : never }[Kind];
/** Only after a Ledger review and the caller's rights have been resolved. */
export async function deliveredLedgerEvent(
  db: Pick<Executor, 'execute'>,
  org: string,
  id: string,
  kind: LedgerNotice,
) {
  if (!Object.hasOwn(contracts, kind)) return null;
  const contract = contracts[kind];
  if (!contract.consumers.some((c) => c === 'ledger')) return null;
  const [row] = rows(
    await db.execute(sql`
   select e.body,e.entity_id from core.event_outbox e join core.event_deliveries d
    on (d.org_id,d.event_id)=(e.org_id,e.id)
   where e.org_id=${org}::uuid and e.id=${id}::uuid and e.kind=${kind} and e.source=${contract.source}
    and d.consumer='ledger' and d.processed_at is not null and d.parked_at is null and d.reason is null`),
  );
  if (!row) return null;
  const parsed = contract.schema.safeParse(row.body);
  if (!parsed.success) return null;
  const event = parsed.data;
  return event.eventId === id && event.tenantId === org && event.entityId === row.entity_id ? event : null;
}

function rows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && 'rows' in value && Array.isArray(value.rows)) return value.rows;
  throw new Error('Unsupported workflow result');
}

/** Publish inside the authorized source transaction. Retries must supply the original envelope. */
export async function publishWorkflow(db: Executor, org: string, source: string, event: Event<Kind>) {
  if (!Object.hasOwn(contracts, event.type)) throw new Error('Unknown workflow');
  const contract = contracts[event.type];
  const e = contract.schema.parse(event);
  if (e.tenantId !== org || source !== contract.source) throw new Error('Wrong workflow scope');
  const body = JSON.stringify(e);
  // A delivery policy must see its parent. A sibling data-modifying CTE
  // shares the original snapshot, so it cannot see the new outbox row.
  // Use a savepoint inside the source transaction to keep retries atomic.
  return db.transaction(async (tx) => {
    const inserted = rows(
      await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'workflow:' + org + ':' + e.type + ':' + e.entityId},0))
 )
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 select ${e.eventId}::uuid,${org}::uuid,${e.type},${source},${e.entityId},${body}::jsonb from locked
 on conflict(id) do nothing returning id`),
    );
    const requireComplete = (deliveries: Record<string, unknown>[]) => {
      const seen = new Set(deliveries.map((row) => row.consumer));
      if (deliveries.length !== contract.consumers.length || !contract.consumers.every((c) => seen.has(c)))
        throw new Error('Incomplete workflow delivery');
    };
    if (inserted.length === 1 && inserted[0]?.id === e.eventId) {
      const deliveries = rows(
        await tx.execute(sql`insert into core.event_deliveries(org_id,event_id,consumer)
 select ${org}::uuid,${e.eventId}::uuid,consumer from unnest(array[${sql.join(
   contract.consumers.map((c) => sql`${c}`),
   sql`,`,
 )}]::text[]) as destinations(consumer)
 returning consumer`),
      );
      requireComplete(deliveries);
      return 'published' as const;
    }
    if (inserted.length !== 0) throw new Error('Conflicting workflow receipt');
    const existing = rows(
      await tx.execute(sql`select d.consumer from core.event_outbox e
 left join core.event_deliveries d on (d.org_id,d.event_id)=(e.org_id,e.id)
 where e.id=${e.eventId}::uuid and e.org_id=${org}::uuid and e.source=${source}
 and e.kind=${e.type} and e.entity_id=${e.entityId} and e.body=${body}::jsonb`),
    );
    if (!existing.length) throw new Error('Conflicting workflow receipt');
    requireComplete(existing);
    return 'duplicate' as const;
  });
}

/** A consumer supplies its canAccess result using the transaction that owns the lease. */
type Gate = { allow: true } | { allow: false; layer: string; code: string };

export class DealOrderConflict extends Error {
  constructor() {
    super('The current deal notification is unavailable for this order');
  }
}

/** Called only from the authorized WMS order transaction, after the native
 * order passed validation. A win is never authority to create an order.
 * Legacy/manual requests may have no notification. A subsequent win replaces
 * an earlier, unredeemed win for the same unique deal-to-order request. */
export async function claimDealOrder(
  tx: Executor,
  org: string,
  deal: string,
  board: string,
  customer: string,
) {
  const [row] = rows(
    await tx.execute(sql`select e.body,e.id,e.sequence_no,d.processed_at,d.parked_at,d.available_at<=now() as ready
 from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
 where e.org_id=${org}::uuid and e.source='crm' and e.kind='deal.won.v1' and e.entity_id=${deal} and d.consumer='wms'
 order by e.sequence_no desc limit 1 for update of d`),
  );
  if (!row) return null;
  const parsed = contracts['deal.won.v1'].schema.safeParse(row.body);
  if (!parsed.success) throw new DealOrderConflict();
  const event = parsed.data;
  if (
    event.tenantId !== org ||
    event.entityId !== deal ||
    event.eventId !== row.id ||
    event.payload.boardId !== board ||
    (event.payload.customerId !== null && event.payload.customerId !== customer) ||
    row.processed_at ||
    row.parked_at ||
    !row.ready
  )
    throw new DealOrderConflict();
  const applied = rows(
    await tx.execute(sql`update core.event_deliveries d set processed_at=now(),
 reason=case when e.id=${event.eventId}::uuid then null else 'superseded_win' end
 from core.event_outbox e where (e.org_id,e.id)=(d.org_id,d.event_id)
 and e.org_id=${org}::uuid and e.source='crm' and e.kind='deal.won.v1' and e.entity_id=${deal}
 and e.sequence_no<=${String(row.sequence_no)}::bigint and d.consumer='wms' and d.processed_at is null and d.parked_at is null
 returning d.event_id`),
  );
  if (!applied.some((r) => r.event_id === event.eventId))
    throw new Error('Order notification was not acknowledged');
  return event.eventId;
}

/** Only transactional database effects belong in handle. Each consumer owns its own lease. */
export async function deliverWorkflow<K extends Kind>(
  db: Executor,
  org: string,
  kind: K,
  consumer: Consumer<K>,
  permit: (tx: Executor, orgId: string, consumer: Consumer<K>, event: Readonly<Event<K>>) => Promise<Gate>,
  handle: (tx: Executor, event: Event<K>) => Promise<void>,
) {
  if (!Object.hasOwn(contracts, kind) || !contracts[kind].consumers.some((c) => c === consumer))
    throw new Error('Invalid workflow route');
  return db.transaction(async (tx) => {
    const contract = contracts[kind];
    const [row] = rows(
      await tx.execute(sql`select e.id,e.body,e.entity_id,d.attempts,d.reason,
 e.created_at<=now()-interval '30 days' as expired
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
    // LC-1 applies only to an explicit plan decision. Unknown denials and
    // configuration errors cannot silently acknowledge a business event.
    const access = await permit(tx, org, consumer, structuredClone(parsed.data) as Event<K>);
    const locked = access.allow === false && access.layer === 'entitlement' && access.code === 'plan.locked';
    const viewOnly =
      access.allow === false && access.layer === 'entitlement' && access.code === 'plan.read_only';
    if (locked || (row.expired === true && (viewOnly || (access.allow && row.reason === 'plan.read_only')))) {
      const reason = locked ? 'skipped_locked' : 'skipped_hold_expired';
      await tx.execute(
        sql`update core.event_deliveries set processed_at=now(),reason=${reason} where ${key}`,
      );
      return 'skipped';
    }
    if (access.allow !== true) {
      // Rotate held receipts behind other ready entities. The sequence predicate
      // still prevents later changes to the same entity from overtaking this one.
      await tx.execute(sql`update core.event_deliveries set available_at=now(),
        reason=case when ${viewOnly} then 'plan.read_only' else reason end where ${key}`);
      return 'held';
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
