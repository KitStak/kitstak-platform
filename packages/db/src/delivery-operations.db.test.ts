import { pendingLedger } from './delivery-operations';
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { databaseReady, createTestOrg } from './programs/test-support';
import {
  expireQuotesSql,
  expireWorkflowsSql,
  workflowDestinations,
  expireBillsSql,
  expireRecoveriesSql,
  failedDeliveries,
  recoverDelivery,
} from './delivery-operations';
it.skipIf(!(await databaseReady(['core.event_deliveries'])))(
  'retains incomplete, parked, unexpected and recent workflow destinations',
  async () => {
    const a = await createTestOrg('expiry');
    try {
      const ids = Array.from({ length: 7 }, () => randomUUID());
      for (const [i, id] of ids.entries()) {
        await a.query(
          `insert into core.event_outbox(id,org_id,kind,source,entity_id,body,created_at)
 values($1,$2,'deal.won.v1','crm',$3,'{}',now()-interval '100 days')`,
          [id, a.orgId, String(i)],
        );
        await a.query(
          `insert into core.event_deliveries(org_id,event_id,consumer,processed_at,parked_at)
 select $1,$2,c,case when c='wms' and $3 in (2,3) then null when c='wms' and $3=4 then now() else now()-interval '91 days' end,
 case when c='wms' and $3=3 then now() end from unnest($4::text[]) c`,
          [
            a.orgId,
            id,
            i,
            [
              ['projects', 'wms'],
              ['projects'],
              ['projects', 'wms'],
              ['projects', 'wms'],
              ['projects', 'wms'],
              ['projects', 'wms', 'ledger'],
              ['projects', 'ledger'],
            ][i],
          ],
        );
      }
      expect(
        await a.query(expireWorkflowsSql + ' returning e.id', [randomUUID(), workflowDestinations]),
      ).toHaveLength(0);
      expect(
        await a.query(expireWorkflowsSql + ' returning e.id', [a.orgId, workflowDestinations]),
      ).toHaveLength(1);
      expect(
        await a.query('select id from core.event_outbox where org_id=$1 order by entity_id', [a.orgId]),
      ).toEqual(ids.slice(1).map((id) => ({ id })));
    } finally {
      await a.destroy();
    }
  },
);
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
      expect(await pendingLedger(a.db, a)).toEqual([
        { source: 'crm', waiting: 0, delayed: 1 },
        { source: 'wms', waiting: 2, delayed: 0 },
      ]);
      expect(await pendingLedger(b.db, b)).toEqual([]);
      await expect(pendingLedger(a.db, { ...a, userId: b.userId })).rejects.toThrow('denied');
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
