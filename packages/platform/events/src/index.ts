import { randomUUID } from 'node:crypto';
import { registry, type BillSent, type WarehouseEvent, type BillChangeKind } from '@kitstak/contracts';
import { sql, type SQL } from 'drizzle-orm';

export interface Executor {
  execute(query: SQL): PromiseLike<unknown>;
  transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>;
}
function rows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows))
    return result.rows;
  throw new Error('Unsupported event query result');
}
const billKinds = sql.join(
  Object.keys(registry).map((k) => sql`${k}`),
  sql`, `,
);
const kind = 'warehouse_bill.sent.v1';
const contract = registry[kind];
/** Call from the WMS unit of work after authorizing the bill and Ledger. One statement, no separate commit. */
export async function publishBill(
  tx: Pick<Executor, 'execute'>,
  input: Pick<BillSent, 'tenantId' | 'actorId' | 'entityVersion' | 'payload'>,
) {
  const body: BillSent = contract.schema.parse({
    ...input,
    type: kind,
    source: contract.source,
    eventId: randomUUID(),
    entityType: 'warehouse_bill',
    entityId: input.payload.billId,
    occurredAt: new Date().toISOString(),
  });
  return append(tx, body);
}
export async function publishBillChange(
  tx: Pick<Executor, 'execute'>,
  tenantId: string,
  note: { id: string; billNumber: string; change: BillChangeKind },
  at: Date,
) {
  const type = `warehouse_bill.${note.change}.v1` as const;
  return append(
    tx,
    registry[type].schema.parse({
      type,
      source: 'wms',
      tenantId,
      actorId: null,
      entityVersion: null,
      eventId: randomUUID(),
      entityId: note.id,
      entityType: 'warehouse_bill',
      occurredAt: at.toISOString(),
      payload: { billId: note.id, billNumber: note.billNumber, change: note.change },
    }),
  );
}
async function append(tx: Pick<Executor, 'execute'>, body: WarehouseEvent) {
  const kind = body.type,
    contract = registry[kind];
  await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'bill:' + body.tenantId + ':' + body.entityId},0))
), event as (
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 select ${body.eventId}::uuid,${body.tenantId}::uuid,${kind},${body.source},${body.entityId},${JSON.stringify(body)}::jsonb from locked
 returning org_id,id)
 insert into core.event_deliveries(org_id,event_id,consumer)
 select org_id,id,${contract.consumers[0]} from event`);
  return body.eventId;
}

/** The delivery lock is the lease. Only local transactional handlers are allowed.
 * The database releases it on disconnect and rolls the handler and receipt back together. */
export async function deliverBill(
  db: Executor,
  org: string,
  permit: () => Promise<boolean>,
  handle: (tx: Executor, event: WarehouseEvent) => Promise<void>,
) {
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const [row] = rows(
      await tx.execute(sql`select e.kind,e.id,e.entity_id,e.body,d.attempts from core.event_deliveries d
 join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
 where d.org_id=${org}::uuid and d.consumer='ledger' and e.kind in (${billKinds}) and e.source='wms'
 and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 and not exists (select from core.event_outbox older join core.event_deliveries prev
 on prev.org_id=older.org_id and prev.event_id=older.id and prev.consumer=d.consumer
 where older.org_id=e.org_id and older.source=e.source and older.entity_id=e.entity_id
 and older.kind in (${billKinds}) and older.sequence_no<e.sequence_no and prev.processed_at is null)
 order by d.available_at,e.sequence_no limit 1 for update of d skip locked`),
    );
    if (!row) return 'empty';
    const key = sql`org_id=${org}::uuid and event_id=${String(row.id)}::uuid and consumer='ledger'`;
    const parsed = registry[row.kind as keyof typeof registry].schema.safeParse(row.body);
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
      await tx.transaction((inner) => handle(inner, parsed.data));
    } catch {
      const attempts = Number(row.attempts) + 1;
      await tx.execute(sql`update core.event_deliveries set attempts=${attempts},reason='handler_failed',parked_at=case when ${attempts}::int>=5 then now() end,
 available_at=now()+make_interval(secs=>${30 * 2 ** Math.min(attempts - 1, 4)}::int) where ${key}`);
      return attempts >= 5 ? 'parked' : 'retry';
    }
    await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null where ${key}`);
    return 'delivered';
  });
}
/** Operator recovery after correcting the cause. Completed receipts cannot be reopened. */
export async function retryParkedBill(db: Executor, org: string, eventId: string) {
  return (
    rows(
      await db.execute(sql`update core.event_deliveries d set parked_at=null,reason=null,attempts=0,available_at=now()
 from core.event_outbox e where e.id=d.event_id and e.org_id=d.org_id and e.kind in (${billKinds}) and e.source='wms'
 and d.org_id=${org}::uuid and d.event_id=${eventId}::uuid and d.consumer='ledger' and d.parked_at is not null and d.processed_at is null returning d.event_id`),
    ).length === 1
  );
}
export { hasPendingPricing, publishPricing, receivePricing } from './quotes';
