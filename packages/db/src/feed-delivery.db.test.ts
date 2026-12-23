import { pulls, runFeedPull } from './feed-pulls';
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { feedSources } from '@kitstak/contracts';
import { databaseReady, createTestOrg } from './programs/test-support';
import { consumeFeeds, feedActivity } from './feed-delivery';
import { failedDeliveries, pendingDeliveries, recoverDelivery } from './delivery-operations';
const testDb = it.skipIf(!(await databaseReady(['core.event_deliveries'])));
testDb('transactional feed rollback and a single freshness receipt on replay', async () => {
  const a = await createTestOrg('feed');
  try {
    const publish = `insert into core.entitlements(id,org_id,module,status,source) values(gen_random_uuid(),$1,'pulse','active','manual')`;
    await expect(
      a.tx(async (client) => {
        await client.query(publish, [a.orgId]);
        throw Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await pendingDeliveries(a.db, a)).toHaveLength(0);
    await a.query(publish, [a.orgId]);
    expect(await pendingDeliveries(a.db, a)).toEqual([
      { source: 'portal', consumer: 'portal', waiting: 1, delayed: 0 },
      { source: 'portal', consumer: 'pulse', waiting: 1, delayed: 0 },
    ]);
    expect(await a.tx((c) => consumeFeeds(c, a.orgId))).toBe(2);
    expect(await a.tx((c) => consumeFeeds(c, a.orgId))).toBe(0);
    expect(await feedActivity(a.db, a)).toHaveLength(2);
  } finally {
    await a.destroy();
  }
});
testDb(
  'each registered table has three publisher triggers and every feed destination consumes once',
  async () => {
    const a = await createTestOrg('feeds');
    try {
      const triggers = await a.query<{ ns: string; t: string; props: string[]; n: number }>(`
select n.nspname ns,c.relname t,string_to_array(encode(g.tgargs,'escape'),E'\\\\000') props,count(*)::integer n
from pg_trigger g join pg_class c on c.oid=g.tgrelid join pg_namespace n on n.oid=c.relnamespace
where g.tgfoid='core.capture_feed()'::regprocedure group by 1,2,3`);
      const flows = new Set(['01', '02', '03', '09', '11', '13', '17', '18', '19', '30']);
      const batch = [];
      for (const [kind, contract] of Object.entries(feedSources)) {
        const ns =
          contract.source === 'projects' ? 'pm' : contract.source === 'portal' ? 'core' : contract.source;
        for (const [table, route] of Object.entries(contract.tables)) {
          for (const flow of route.flows) flows.add(flow);
          expect(
            triggers.find((r) => r.ns === ns && r.t === table),
            ns + '.' + table,
          ).toMatchObject({ n: 3, props: [contract.source, route.consumers.join(' '), ''] });
          const eventId = randomUUID();
          const body = {
            type: kind,
            source: contract.source,
            eventId,
            tenantId: a.orgId,
            entityId: a.orgId,
            entityVersion: null,
            actorId: null,
            entityType: contract.source + '_feed',
            occurredAt: new Date().toISOString(),
            payload: { table, operation: 'UPDATE' },
          };
          batch.push({ body, consumers: route.consumers });
        }
      }
      expect([...flows].sort()).toEqual(Array.from({ length: 38 }, (_, i) => String(i + 1).padStart(2, '0')));
      await a.query(
        `with batch as (select * from jsonb_to_recordset($1::jsonb) r(body jsonb, consumers text[])),
ins as (insert into core.event_outbox(id,org_id,entity_id,source,kind,body)
select (body->>'eventId')::uuid,$2::uuid,$2::uuid::text,body->>'source',body->>'type',body from batch returning id)
insert into core.event_deliveries(org_id,event_id,consumer)
select $2::uuid,id,unnest(consumers) from ins join batch on id=(body->>'eventId')::uuid`,
        [JSON.stringify(batch), a.orgId],
      );
      expect(await a.tx((c) => consumeFeeds(c, randomUUID()))).toBe(0);
      const count = batch.flatMap((x) => x.consumers).length;
      const scheduled = pulls.flatMap((r) => r.tables).length;
      expect(await a.tx((c) => consumeFeeds(c, a.orgId))).toBe(count - scheduled);
      for (const { source, consumer } of pulls) {
        const dst = consumer as Parameters<typeof runFeedPull>[2];
        const pull = (handler: () => Promise<'ok' | 'failed'>) =>
          runFeedPull(a.db, a.orgId, dst, source, handler);
        let effects = 0;
        expect(await pull(async () => 'failed')).toBe(true);
        expect(await pull(async () => 'ok')).toBe(false);
        await a.query(
          "update core.event_deliveries set available_at=now() where org_id=$1 and reason='handler_failed'",
          [a.orgId],
        );
        const reconcile = async () => {
          effects++;
          return 'ok' as const;
        };
        expect(await pull(reconcile)).toBe(true);
        expect(await pull(reconcile)).toBe(false);
        expect(effects).toBe(1);
      }
      expect(await pendingDeliveries(a.db, a)).toEqual([]);
      expect(await a.tx((c) => consumeFeeds(c, a.orgId))).toBe(0);
    } finally {
      await a.destroy();
    }
  },
);

testDb('restricted Projects discovery matches the warehouse pull contract', async () => {
  const a = await createTestOrg('feed-route');
  try {
    const [fn] = await a.query<{ body: string }>(
      "select pg_get_functiondef('core.pending_signal_orgs(text,uuid,integer)'::regprocedure) as body",
    );
    const tables = fn?.body.match(
      /'wms_feed[.]invalidated[.]v1' AND e[.]body#>>'[{]payload,table[}]' IN [(]([^)]+)[)]/,
    )?.[1];
    const route = pulls.find((r) => r.consumer === 'projects' && r.source === 'wms');
    expect(
      tables
        ?.replaceAll("'", '')
        .split(',')
        .map((t) => t.trim())
        .sort(),
    ).toEqual(route?.tables.slice().sort());
  } finally {
    await a.destroy();
  }
});

// DATA-07: the five minute pull lease shared by Projects, Pulse, Ledger, Crew and the CRM.
testDb(
  'a pull whose worker is lost keeps its lease, is taken again when it runs out, and the late worker settles nothing',
  async () => {
    const a = await createTestOrg('feed-lost');
    try {
      const route = pulls.find((r) => r.consumer === 'pulse' && r.source === 'wms')!;
      const eventId = randomUUID();
      const body = {
        type: route.kind,
        source: route.source,
        eventId,
        tenantId: a.orgId,
        entityId: a.orgId,
        entityVersion: null,
        actorId: null,
        entityType: route.source + '_feed',
        occurredAt: new Date().toISOString(),
        payload: { table: route.tables[0], operation: 'UPDATE' },
      };
      await a.query(
        `with ins as (insert into core.event_outbox(id,org_id,entity_id,source,kind,body)
values($1::uuid,$2::uuid,$2::uuid::text,$3,$4,$5::jsonb) returning id)
insert into core.event_deliveries(org_id,event_id,consumer) select $2::uuid,id,'pulse' from ins`,
        [eventId, a.orgId, route.source, route.kind, JSON.stringify(body)],
      );
      const receipt = async () =>
        (
          await a.query<{ attempts: number; done: boolean; parked: boolean; leased: boolean }>(
            `select attempts,processed_at is not null done,parked_at is not null parked,available_at>now() leased
from core.event_deliveries where org_id=$1 and event_id=$2::uuid and consumer='pulse'`,
            [a.orgId, eventId],
          )
        )[0];
      // The first worker claims, does its work and dies before it can settle: its second
      // statement never reaches the database. It is kept to be sent late, below.
      let late: (() => PromiseLike<unknown>) | undefined;
      let calls = 0;
      const lost = {
        execute: (query: Parameters<typeof a.db.execute>[0]) => {
          if (++calls === 1) return a.db.execute(query);
          late = () => a.db.execute(query);
          return Promise.reject(new Error('connection lost'));
        },
      } as typeof a.db;
      let effects = 0;
      const work = async () => {
        effects++;
        return 'ok' as const;
      };
      await expect(runFeedPull(lost, a.orgId, 'pulse', 'wms', work)).rejects.toThrow('connection lost');
      expect(effects).toBe(1);
      // The lost try counts, so a worker that always dies cannot go round for ever (F-154).
      expect(await receipt()).toEqual({ attempts: 1, done: false, parked: false, leased: true });
      // While the lease holds, nobody else takes the delivery.
      expect(await runFeedPull(a.db, a.orgId, 'pulse', 'wms', work)).toBe(false);
      expect(effects).toBe(1);
      // The lease runs out and the next worker takes it and finishes.
      await a.query(
        `update core.event_deliveries set available_at=now()-interval '1 second' where org_id=$1 and event_id=$2::uuid`,
        [a.orgId, eventId],
      );
      // The lost worker's settle arrives while the next worker holds the delivery: it names a
      // lease that is gone, so it closes nothing.
      const takeover = async () => {
        await late!();
        expect(await receipt()).toEqual({ attempts: 2, done: false, parked: false, leased: true });
        return work();
      };
      expect(await runFeedPull(a.db, a.orgId, 'pulse', 'wms', takeover)).toBe(true);
      expect(effects).toBe(2);
      const settled = await receipt();
      expect(settled).toMatchObject({ attempts: 1, done: true, parked: false });
      // And it changes nothing once the delivery is closed.
      await late!();
      expect(await receipt()).toEqual(settled);
      expect(await runFeedPull(a.db, a.orgId, 'pulse', 'wms', work)).toBe(false);
      expect(effects).toBe(2);
    } finally {
      await a.destroy();
    }
  },
);

// F-154: only a reported failure used to count, so a pull that killed its worker ran again every five
// minutes for ever and nobody was told.
testDb('a pull whose worker always dies is parked after five tries, and a retry starts again', async () => {
  const a = await createTestOrg('feed-dies');
  try {
    const route = pulls.find((r) => r.consumer === 'pulse' && r.source === 'wms')!;
    const eventId = randomUUID();
    const body = {
      type: route.kind,
      source: route.source,
      eventId,
      tenantId: a.orgId,
      entityId: a.orgId,
      entityVersion: null,
      actorId: null,
      entityType: route.source + '_feed',
      occurredAt: new Date().toISOString(),
      payload: { table: route.tables[0], operation: 'UPDATE' },
    };
    await a.query(
      `with ins as (insert into core.event_outbox(id,org_id,entity_id,source,kind,body)
values($1::uuid,$2::uuid,$2::uuid::text,$3,$4,$5::jsonb) returning id)
insert into core.event_deliveries(org_id,event_id,consumer) select $2::uuid,id,'pulse' from ins`,
      [eventId, a.orgId, route.source, route.kind, JSON.stringify(body)],
    );
    const receipt = async () =>
      (
        await a.query<{ attempts: number; done: boolean; parked: boolean; reason: string | null }>(
          `select attempts,processed_at is not null done,parked_at is not null parked,reason
from core.event_deliveries where org_id=$1 and event_id=$2::uuid and consumer='pulse'`,
          [a.orgId, eventId],
        )
      )[0];
    const leaseRunsOut = () =>
      a.query(
        `update core.event_deliveries set available_at=now()-interval '1 second' where org_id=$1 and event_id=$2::uuid`,
        [a.orgId, eventId],
      );
    let runs = 0;
    const work = (status: 'ok' | 'skipped') => async () => {
      runs++;
      return status;
    };
    // A pull that had nothing to do is not a try, however often it happens.
    for (let turn = 0; turn < 6; turn++) {
      await runFeedPull(a.db, a.orgId, 'pulse', 'wms', work('skipped'));
      await leaseRunsOut();
    }
    expect(await receipt()).toEqual({ attempts: 0, done: false, parked: false, reason: null });
    runs = 0;
    for (let turn = 1; turn <= 5; turn++) {
      let calls = 0;
      const dies = {
        execute: (query: Parameters<typeof a.db.execute>[0]) =>
          ++calls === 1 ? a.db.execute(query) : Promise.reject(new Error('worker died')),
      } as typeof a.db;
      await expect(runFeedPull(dies, a.orgId, 'pulse', 'wms', work('ok'))).rejects.toThrow('worker died');
      expect(await receipt()).toEqual({ attempts: turn, done: false, parked: false, reason: null });
      await leaseRunsOut();
    }
    // The next worker does not run it a sixth time. It parks it for a person.
    expect(await runFeedPull(a.db, a.orgId, 'pulse', 'wms', work('ok'))).toBe(false);
    expect(runs).toBe(5);
    expect(await receipt()).toEqual({ attempts: 5, done: false, parked: true, reason: 'handler_failed' });
    const [failed] = await failedDeliveries(a.db, a);
    expect(failed).toMatchObject({ id: eventId, consumer: 'pulse', attempts: 5, reason: 'handler_failed' });
    expect(await recoverDelivery(a.db, a, eventId, failed!.parked, 'pulse')).toBe(true);
    expect(await runFeedPull(a.db, a.orgId, 'pulse', 'wms', work('ok'))).toBe(true);
    expect(await receipt()).toMatchObject({ attempts: 0, done: true, parked: false });
  } finally {
    await a.destroy();
  }
});
