import { pendingDeliveries } from './delivery-operations';
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { databaseReady, createTestOrg } from './programs/test-support';
import {
  expireQuotesSql,
  expireBillsSql,
  expireRecoveriesSql,
  dismissDelivery,
  failedDeliveries,
  parkedDeliveries,
  recoverDelivery,
} from './delivery-operations';
it.skipIf(!(await databaseReady(['core.event_recoveries'])))(
  'recovers only the selected workflow destination and records it once',
  async () => {
    const a = await createTestOrg('routes');
    const id = randomUUID();
    try {
      await a.query(
        "insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,'deal.won.v1','crm','qa','{}')",
        [id, a.orgId],
      );
      await a.query(
        "insert into core.event_deliveries(org_id,event_id,consumer,parked_at,attempts,reason) select $1,$2,c,now(),5,'handler_failed' from unnest(array['wms','projects','ledger']) c",
        [a.orgId, id],
      );
      const failures = await failedDeliveries(a.db, a);
      expect(failures.map((f) => f.consumer)).toEqual(['projects', 'wms']);
      const parked = failures[0]!.parked;
      expect(await recoverDelivery(a.db, a, id, parked, 'ledger')).toBe(false);
      expect(await recoverDelivery(a.db, a, id, parked, 'projects')).toBe(true);
      expect(await recoverDelivery(a.db, a, id, parked, 'projects')).toBe(false);
      expect((await failedDeliveries(a.db, a)).map((f) => f.consumer)).toEqual(['wms']);
      expect(
        await a.query('select consumer,actor_id,attempts from core.event_recoveries where event_id=$1', [id]),
      ).toEqual([{ consumer: 'projects', actor_id: a.userId, attempts: 5 }]);
    } finally {
      await a.destroy();
    }
  },
);
it.skipIf(!(await databaseReady(['core.event_recoveries'])))(
  'fences recovery by tenant and failure generation, retains unsettled and recent deliveries',
  async () => {
    const a = await createTestOrg('ops'),
      b = await createTestOrg('ops2');
    try {
      await a.query(
        `with inserted as (
insert into core.event_outbox(id,org_id,kind,source,entity_id,body) select gen_random_uuid(),$1,'warehouse_bill.approved.v1','wms',label,'{}'::jsonb from unnest(array['pending','parked','old','recent','mixed','bad']) as label returning *)
insert into core.event_deliveries(org_id,event_id,consumer,processed_at,parked_at,reason)
select org_id,id,'ledger',case when entity_id in ('old','mixed') then now()-interval '91 days' when entity_id='recent' then now() end,
case when entity_id in ('parked','bad') then now() end,case when entity_id='parked' then 'handler_failed' when entity_id='bad' then 'invalid_contract' end from inserted`,
        [a.orgId],
      );
      await a.query(
        "insert into core.event_deliveries(org_id,event_id,consumer) select org_id,id,'other' from core.event_outbox where org_id=$1 and entity_id='mixed'",
        [a.orgId],
      );
      const rows = await failedDeliveries(a.db, a);
      expect(rows).toHaveLength(2);
      expect(await failedDeliveries(b.db, b)).toEqual([]);
      await expect(failedDeliveries(a.db, { ...a, userId: b.userId })).rejects.toThrow('denied');
      const parked = rows.find((x) => x.reason === 'handler_failed')!,
        bad = rows.find((x) => x.reason === 'invalid_contract')!;
      expect(await recoverDelivery(b.db, b, parked.id, parked.parked, 'ledger')).toBe(false);
      expect(await recoverDelivery(a.db, a, bad.id, bad.parked, 'ledger')).toBe(false);
      expect(await recoverDelivery(a.db, a, parked.id, '2000-01-01', 'ledger')).toBe(false);
      expect(
        (
          await Promise.all([1, 2].map(() => recoverDelivery(a.db, a, parked.id, parked.parked, 'ledger')))
        ).sort(),
      ).toEqual([false, true]);
      await a.query(
        `with events as (
 insert into core.event_outbox(id,org_id,kind,source,entity_id,body) select gen_random_uuid(),$1,'quote.approved.v1','crm',label,'{}'::jsonb from unnest(array['q-old','q-open','q-new']) as label returning *)
 insert into core.event_deliveries(org_id,event_id,consumer,processed_at) select org_id,id,'ledger',case entity_id when 'q-old' then now()-interval '91 days' when 'q-new' then now() end from events`,
        [a.orgId],
      );
      await a.query(
        "update core.event_deliveries d set available_at=now()+interval '1 hour' from core.event_outbox e where e.id=d.event_id and e.org_id=$1 and e.entity_id='q-open'",
        [a.orgId],
      );
      expect(await pendingDeliveries(a.db, a)).toEqual([
        { consumer: 'ledger', source: 'crm', waiting: 0, delayed: 1 },
        { consumer: 'ledger', source: 'wms', waiting: 2, delayed: 0 },
      ]);
      expect(await pendingDeliveries(b.db, b)).toEqual([]);
      await expect(pendingDeliveries(a.db, { ...a, userId: b.userId })).rejects.toThrow('denied');
      await a.query(expireQuotesSql, [b.orgId]);
      expect(
        await a.query("select id from core.event_outbox where org_id=$1 and source='crm'", [a.orgId]),
      ).toHaveLength(3);
      await a.query(expireQuotesSql, [a.orgId]);
      await a.query(expireBillsSql, [a.orgId]);
      await a.query(expireRecoveriesSql, [a.orgId]);
      expect(
        await a.query('select entity_id from core.event_outbox where org_id=$1 order by entity_id', [
          a.orgId,
        ]),
      ).toEqual(
        ['bad', 'mixed', 'parked', 'pending', 'q-new', 'q-open', 'recent'].map((entity_id) => ({
          entity_id,
        })),
      );
      expect(await a.query('select actor_id from core.event_recoveries where org_id=$1', [a.orgId])).toEqual([
        { actor_id: a.userId },
      ]);
      await a.query(
        "update core.event_recoveries set recovered_at=now()-interval '366 days' where org_id=$1",
        [a.orgId],
      );
      await a.query(expireRecoveriesSql, [a.orgId]);
      expect(await a.query('select id from core.event_recoveries where org_id=$1', [a.orgId])).toHaveLength(
        0,
      );
    } finally {
      await a.destroy();
      await b.destroy();
    }
  },
);
it.skipIf(!(await databaseReady(['core.event_recoveries'])))(
  'dismisses one parked delivery of any reason once, for its workspace only, and records who did it',
  async () => {
    const a = await createTestOrg('dismiss'),
      b = await createTestOrg('dismiss2');
    try {
      await a.query(
        `with inserted as (
insert into core.event_outbox(id,org_id,kind,source,entity_id,body) select gen_random_uuid(),$1,'warehouse_bill.approved.v1','wms',label,'{}'::jsonb from unnest(array['failed','bad','open']) as label returning *)
insert into core.event_deliveries(org_id,event_id,consumer,parked_at,attempts,reason)
select org_id,id,'ledger',case when entity_id<>'open' then now() end,case when entity_id='failed' then 5 else 0 end,
case entity_id when 'failed' then 'handler_failed' when 'bad' then 'invalid_contract' end from inserted`,
        [a.orgId],
      );
      const rows = await failedDeliveries(a.db, a);
      const failed = rows.find((x) => x.reason === 'handler_failed')!,
        bad = rows.find((x) => x.reason === 'invalid_contract')!;
      const [open] = await a.query<{ id: string }>(
        "select id from core.event_outbox where org_id=$1 and entity_id='open'",
        [a.orgId],
      );
      await expect(
        dismissDelivery(a.db, { ...a, userId: b.userId }, failed.id, failed.parked, 'ledger'),
      ).rejects.toThrow('denied');
      expect(await dismissDelivery(b.db, b, failed.id, failed.parked, 'ledger')).toBe(false);
      expect(await dismissDelivery(a.db, a, failed.id, '2000-01-01', 'ledger')).toBe(false);
      expect(await dismissDelivery(a.db, a, failed.id, failed.parked, 'projects')).toBe(false);
      // A delivery that is not parked is still the consumer's to run.
      expect(await dismissDelivery(a.db, a, open!.id, failed.parked, 'ledger')).toBe(false);
      expect(
        (
          await Promise.all([1, 2].map(() => dismissDelivery(a.db, a, failed.id, failed.parked, 'ledger')))
        ).sort(),
      ).toEqual([false, true]);
      // An event that cannot be retried can still be dismissed.
      expect(await recoverDelivery(a.db, a, bad.id, bad.parked, 'ledger')).toBe(false);
      expect(await dismissDelivery(a.db, a, bad.id, bad.parked, 'ledger')).toBe(true);
      expect(await failedDeliveries(a.db, a)).toEqual([]);
      // Dismissed is done: nothing can queue it again.
      expect(await recoverDelivery(a.db, a, failed.id, failed.parked, 'ledger')).toBe(false);
      expect(
        await a.query(
          `select e.entity_id,d.processed_at is not null closed,d.parked_at is not null parked,d.reason
             from core.event_deliveries d join core.event_outbox e on e.id=d.event_id where d.org_id=$1 order by e.entity_id`,
          [a.orgId],
        ),
      ).toEqual([
        { entity_id: 'bad', closed: true, parked: false, reason: 'dismissed' },
        { entity_id: 'failed', closed: true, parked: false, reason: 'dismissed' },
        { entity_id: 'open', closed: false, parked: false, reason: null },
      ]);
      expect(
        await a.query(
          'select actor_id,consumer,attempts,reason from core.event_recoveries where org_id=$1 order by reason',
          [a.orgId],
        ),
      ).toEqual([
        { actor_id: a.userId, consumer: 'ledger', attempts: 5, reason: 'dismissed:handler_failed' },
        { actor_id: a.userId, consumer: 'ledger', attempts: 0, reason: 'dismissed:invalid_contract' },
      ]);
    } finally {
      await a.destroy();
      await b.destroy();
    }
  },
);
it.skipIf(!(await databaseReady(['core.event_recoveries'])))(
  'lists the oldest parked deliveries of one app, the same rows Portal lists for it, up to a limit',
  async () => {
    const a = await createTestOrg('parked');
    try {
      const park = (count: number) =>
        a.query(
          `with inserted as (
insert into core.event_outbox(id,org_id,kind,source,entity_id,body) select gen_random_uuid(),$1,'warehouse_bill.approved.v1','wms','b','{}'::jsonb from generate_series(1,$2::int) returning *)
insert into core.event_deliveries(org_id,event_id,consumer,parked_at,attempts,reason)
select org_id,id,'ledger',now()-random()*interval '1 day',5,'handler_failed' from inserted`,
          [a.orgId, count],
        );
      await park(50);
      const full = await parkedDeliveries(a.db, a.orgId, 'ledger');
      expect(full.more).toBe(false);
      const portal = await failedDeliveries(a.db, a);
      expect(full.rows.map((row) => row.id)).toEqual(portal.map((row) => row.id));
      expect(await parkedDeliveries(a.db, a.orgId, 'crew')).toEqual({ rows: [], more: false });
      await park(1);
      const over = await parkedDeliveries(a.db, a.orgId, 'ledger');
      expect(over.more).toBe(true);
      expect(over.rows).toHaveLength(50);
    } finally {
      await a.destroy();
    }
  },
);
