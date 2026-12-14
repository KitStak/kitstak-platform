import { randomUUID } from 'node:crypto';
import { approvedQuote, type ApprovedQuote } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './index';
/** Only estimate-backed approvals are addressed to Ledger. No client data or notes. */
export async function publishPricing(
  tx: Pick<Executor, 'execute'>,
  tenantId: string,
  actorId: string,
  payload: ApprovedQuote['payload'],
) {
  const e = approvedQuote.parse({
    type: 'quote.approved.v1',
    source: 'crm',
    eventId: randomUUID(),
    actorId,
    tenantId,
    entityType: 'quote',
    entityId: payload.quoteId,
    entityVersion: 1,
    occurredAt: new Date().toISOString(),
    payload,
  });
  await tx.execute(sql`with saved as (
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 values(${e.eventId},${tenantId},${e.type},'crm',${e.entityId},${JSON.stringify(e)}::jsonb) returning org_id,id)
 insert into core.event_deliveries(org_id,event_id,consumer) select org_id,id,'ledger' from saved`);
  return e.eventId;
}

/** Ledger's scoped node-postgres transaction. An estimate is linked to at most one quote. */
export async function receivePricing(
  db: Executor,
  org: string,
  estimate: string,
  permit: () => Promise<boolean>,
  handle: (tx: Executor, event: ApprovedQuote) => Promise<void>,
) {
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const result =
      (await tx.execute(sql`select e.id,e.entity_id,e.body,d.attempts from core.event_deliveries d join core.event_outbox e on e.id=d.event_id and e.org_id=d.org_id
 where d.org_id=${org} and d.consumer='ledger' and e.source='crm' and e.kind='quote.approved.v1'
 and e.body#>>'{payload,ledgerEstimateId}'=${estimate} and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 order by e.sequence_no limit 1 for update of d skip locked`)) as {
        rows: { id: string; entity_id: string; body: unknown; attempts: number }[];
      };
    const row = result.rows[0];
    if (!row) return 'empty';
    const key = sql`org_id=${org} and event_id=${row.id} and consumer='ledger'`;
    const parsed = approvedQuote.safeParse(row.body);
    if (
      !parsed.success ||
      parsed.data.eventId !== row.id ||
      parsed.data.tenantId !== org ||
      parsed.data.entityId !== row.entity_id ||
      parsed.data.payload.ledgerEstimateId !== estimate
    ) {
      await tx.execute(
        sql`update core.event_deliveries set parked_at=now(),reason='invalid_contract' where ${key}`,
      );
      return 'parked';
    }
    try {
      await tx.transaction((inner) => handle(inner, parsed.data));
    } catch {
      const n = row.attempts + 1;
      await tx.execute(
        sql`update core.event_deliveries set attempts=${n},reason='handler_failed',parked_at=case when ${n}::int>=5 then now() end,available_at=now()+make_interval(secs=>${30 * 2 ** Math.min(n - 1, 4)}::int) where ${key}`,
      );
      return n >= 5 ? 'parked' : 'retry';
    }
    await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null where ${key}`);
    return 'delivered';
  });
}

export async function hasPendingPricing(db: Executor, orgId: string, estimate: string) {
  const result = await db.execute(
    sql`select 1 from core.event_outbox e join core.event_deliveries d on e.org_id=d.org_id and e.id=d.event_id where e.org_id=${orgId} and e.kind='quote.approved.v1' and e.source='crm' and e.body#>>'{payload,ledgerEstimateId}'=${estimate} and d.consumer='ledger' and d.processed_at is null and d.parked_at is null and d.available_at<=now() limit 1`,
  );
  return (result as { rows: unknown[] }).rows.length > 0;
}
