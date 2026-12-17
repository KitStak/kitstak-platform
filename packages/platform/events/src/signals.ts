import { randomUUID } from 'node:crypto';
import { feedSources, signalContracts as contracts, type Signal, type SignalKind } from '@kitstak/contracts';
import { sql } from 'drizzle-orm';
import type { Executor } from './index';
export type { Signal, SignalKind } from '@kitstak/contracts';
type Consumer = 'projects' | 'pulse';
function rows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && 'rows' in value && Array.isArray(value.rows)) return value.rows;
  throw Error('Unexpected signal result');
}
// Each kind has one destination. Do not accumulate undeliverable events for absent destinations.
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
    const inserted = rows(
      await tx.execute(sql`with locked as materialized (
 select pg_advisory_xact_lock(hashtextextended(${'signal:' + org + ':' + kind + ':' + entityId},0))
 )
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
 select ${eventId}::uuid,${org}::uuid,${kind},${source},${entityId},${JSON.stringify(body)}::jsonb from locked
 where exists (select from core.entitlements where org_id=${org}::uuid and module=${consumer} and revoked_at is null)
 returning 1`),
    );
    if (!inserted.length) return null;
    await tx.execute(sql`insert into core.event_deliveries(org_id,event_id,consumer)
      values(${org}::uuid,${eventId}::uuid,${consumer})`);
    return eventId;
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

const warehouseTables = Object.entries<{ flows: readonly string[]; consumers: readonly string[] }>(
  feedSources['wms_feed.invalidated.v1'].tables,
)
  .filter(([, route]) => route.consumers.includes('projects') && route.flows.includes('10'))
  .map(([table]) => sql`${table}`);

// Closing a Pulse period must also wait for delayed and parked program changes.
// Return timestamps only so callers can aggregate these and older inbox rows atomically.
export function pendingProgramSignalTimes(org: string) {
  return sql`SELECT e.created_at FROM core.event_outbox e
  JOIN core.event_deliveries d ON (e.org_id,e.id)=(d.org_id,d.event_id)
  WHERE d.org_id=${org}::uuid AND e.kind='program.changed.v1' AND e.source='projects'
  AND d.consumer='pulse' AND d.processed_at IS NULL`;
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
 where d.consumer=${consumer} and (${route(consumer)} or (d.consumer='projects' and (e.source='wms' AND e.kind='wms_feed.invalidated.v1' AND e.body#>>'{payload,table}' IN (${sql.join(warehouseTables, sql`,`)})))) and d.processed_at is null and d.parked_at is null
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
      await tx.execute(sql`select e.kind,e.id,e.body,e.entity_id,e.sequence_no,d.attempts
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
    // Pulse rereads current facts instead of applying deltas. Only fold the contiguous,
    // validated burst locked before the refresh. A change during the pull stays pending.
    const ids = [parsed.data.eventId];
    if (consumer === 'pulse') {
      const next = rows(
        await tx.execute(sql`
        select e.id,e.body,d.available_at<=now() and d.parked_at is null as ready
          from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=${org}::uuid and d.consumer=${consumer} and e.source=${contract.source}
          and e.kind=${parsed.data.type} and e.entity_id=${parsed.data.entityId} and d.processed_at is null
          and e.sequence_no>${String(row.sequence_no)}::bigint order by e.sequence_no limit 99 for update of d`),
      );
      for (const item of next) {
        const signal = contract.schema.safeParse(item.body);
        if (
          !item.ready ||
          !signal.success ||
          signal.data.tenantId !== org ||
          signal.data.entityId !== parsed.data.entityId ||
          signal.data.eventId !== item.id
        )
          break;
        ids.push(signal.data.eventId);
      }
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
    await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null where org_id=${org}::uuid and consumer=${consumer}
      and event_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`,`,
      )})`);
    return 'delivered';
  });
}

// Initial program import reads every program in the workspace. Claim only the valid,
// ready snapshot that precedes that read. A failed import leaves all receipts pending.
export async function importProgramSignals(
  db: Executor,
  org: string,
  refresh: (tx: Executor) => Promise<void>,
) {
  return db.transaction(async (tx) => {
    const pending = rows(
      await tx.execute(sql`
     select e.id,e.entity_id,e.body,d.parked_at is null and d.available_at<=now() as ready
     from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id)
     where d.org_id=${org}::uuid and d.consumer='pulse' and e.kind='program.changed.v1'
       and e.source='projects' and d.processed_at is null order by e.sequence_no for update of d`),
    );
    const ids = pending.map((row) => {
      const event = contracts['program.changed.v1'].schema.parse(row.body);
      if (
        !row.ready ||
        event.tenantId !== org ||
        event.eventId !== row.id ||
        event.entityId !== row.entity_id
      )
        throw new Error('Program refresh requires delivery recovery');
      return event.eventId;
    });
    await refresh(tx);
    if (ids.length)
      await tx.execute(sql`update core.event_deliveries set processed_at=now(),reason=null
    where org_id=${org}::uuid and consumer='pulse' and event_id=any(${'{' + ids.join(',') + '}'}::uuid[])`);
  });
}
