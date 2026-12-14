import { randomUUID } from 'node:crypto';
import { registry, type BillSent } from '@kitstak/contracts';
import { sql, type SQL } from 'drizzle-orm';

interface Executor {
  execute(query: SQL): PromiseLike<unknown>;
  transaction<T>(fn: (tx: Executor) => Promise<T>): Promise<T>;
}
function rows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows))
    return result.rows;
  throw new Error('Unsupported event query result');
}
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
  await tx.execute(sql`with event as (
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 values(${body.eventId}::uuid,${body.tenantId}::uuid,${kind},${body.source},${body.entityId},${JSON.stringify(body)}::jsonb)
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
  handle: (tx: Executor, event: BillSent) => Promise<void>,
) {
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const [row] = rows(
      await tx.execute(sql`select e.id,e.entity_id,e.body,d.attempts from core.event_deliveries d
 join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
 where d.org_id=${org}::uuid and d.consumer='ledger' and e.kind=${kind} and e.source='wms'
 and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 order by d.available_at,e.created_at,e.id limit 1 for update of d skip locked`),
    );
    if (!row) return 'empty';
    const key = sql`org_id=${org}::uuid and event_id=${String(row.id)}::uuid and consumer='ledger'`;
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
 from core.event_outbox e where e.id=d.event_id and e.org_id=d.org_id and e.kind=${kind} and e.source='wms'
 and d.org_id=${org}::uuid and d.event_id=${eventId}::uuid and d.consumer='ledger' and d.parked_at is not null and d.processed_at is null returning d.event_id`),
    ).length === 1
  );
}
