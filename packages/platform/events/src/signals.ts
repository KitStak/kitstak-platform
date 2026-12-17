import { randomUUID } from 'node:crypto';
import { signalContracts as contracts, type Signal, type SignalKind } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './index';
export type { Signal, SignalKind } from '@kitstak/contracts';
type Consumer = 'projects' | 'pulse';
function rows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && 'rows' in value && Array.isArray(value.rows)) return value.rows;
  throw Error('Unexpected signal result');
}
// Each kind has one destination. Keep the event even when the destination is absent.
export async function publishSignal(
  db: Executor,
  org: string,
  kind: SignalKind,
  entityId: string,
  payload: Record<string, unknown>,
  actorId: string | null = null,
) {
  const {
    source,
    consumers: [consumer],
  } = contracts[kind];
  const eventId = randomUUID();
  const body = contracts[kind].schema.parse({
    type: kind,
    eventId,
    tenantId: org,
    entityType: kind.split('.')[0],
    entityId,
    entityVersion: null,
    actorId,
    source,
    occurredAt: new Date().toISOString(),
    payload,
  });
  return db.transaction(async (tx) => {
    await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'signal:' + org + ':' + kind + ':' + entityId},0))
 )
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 select ${eventId}::uuid,${org}::uuid,${kind},${source},${entityId},${JSON.stringify(body)}::jsonb from locked
 `);
    const deliveries = rows(
      await tx.execute(sql`
 insert into core.event_deliveries(org_id,event_id,consumer)
 select ${org}::uuid,${eventId}::uuid,${consumer} where exists(select from core.entitlements
 where org_id=${org}::uuid and module=${consumer} and revoked_at is null) returning 1`),
    );
    return deliveries.length ? eventId : null;
  });
}
function route(consumer: Consumer) {
  return sql.join(
    Object.entries(contracts)
      .filter(([, c]) => c.consumers[0] === consumer)
      .map(([kind, c]) => sql`(e.kind=${kind} and e.source=${c.source})`),
    sql` or `,
  );
}

export async function pendingSignalOrgs(
  db: Pick<Executor, 'execute'>,
  consumer: Consumer,
  after: string | null,
  limit: number,
) {
  if (
    consumer === 'projects' &&
    /^postgres(?:ql)?:\/\/kitstak_projects[.:]/.test(process.env.DATABASE_URL ?? '')
  ) {
    return rows(
      await db.execute(sql`select org_id from core.pending_signal_orgs(${consumer},${after}::uuid,${limit})`),
    ).map((r) => String(r.org_id));
  }
  return rows(
    await db.execute(sql`select distinct d.org_id from core.event_deliveries d
 join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
 where d.consumer=${consumer} and (${route(consumer)}) and d.processed_at is null and d.parked_at is null
 and d.available_at<=now() and (${after}::uuid is null or d.org_id>${after}::uuid)
 order by d.org_id limit ${limit}`),
  ).map((r) => String(r.org_id));
}

export async function deliverSignal(
  db: Executor,
  org: string,
  consumer: Consumer,
  permit: () => Promise<boolean>,
  handle: (tx: Executor, event: Signal) => Promise<void>,
): Promise<'held' | 'empty' | 'retry' | 'parked' | 'delivered'> {
  if (!(await permit())) return 'held';
  return db.transaction(async (tx) => {
    const [row] = rows(
      await tx.execute(sql`select e.kind,e.id,e.body,e.entity_id,d.attempts
 from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
 where d.org_id=${org}::uuid and d.consumer=${consumer} and (${route(consumer)})
 and d.processed_at is null and d.parked_at is null and d.available_at<=now()
 and not exists(select from core.event_outbox older join core.event_deliveries prev
 on (older.org_id,older.id)=(prev.org_id,prev.event_id)
 where older.org_id=e.org_id and older.kind=e.kind and older.source=e.source and older.entity_id=e.entity_id
 and prev.consumer=d.consumer and prev.processed_at is null and prev.reason is distinct from 'invalid_contract' and older.sequence_no<e.sequence_no)
 order by d.available_at,e.sequence_no limit 1 for update of d skip locked`),
    );
    if (!row) return 'empty';
    const contract = contracts[row.kind as SignalKind];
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
      await tx.transaction((inner) => handle(inner, parsed.data));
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
