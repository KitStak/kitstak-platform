import { randomUUID } from 'node:crypto';
import { failedDeliveries, recoverDelivery } from '../../../db/src/delivery-operations';
const key = crypto.randomUUID(),
  day = '2026-12-14',
  now = day + 'T00:00:00Z';
const cases = [
  [
    'work_order.released.v1',
    'wms',
    {
      workOrderId: key,
      code: 'WO',
      buildId: null,
      customerId: key,
      kitItemId: key,
      quantity: 1,
      warehouseId: key,
      dueOn: null,
    },
  ],
  [
    'production.completed.v1',
    'projects',
    { programId: key, buildId: key, variantId: key, unitsBuilt: 1, workDate: day, workOrderId: null },
  ],
  [
    'inventory.received.v1',
    'wms',
    {
      receiptId: key,
      purchaseOrderId: key,
      customerId: key,
      lines: [{ itemId: key, expected: 1, received: 1, damaged: 0 }],
      receivedAt: now,
    },
  ],
  [
    'shipment.confirmed.v1',
    'wms',
    {
      shipmentOrderId: key,
      customerId: key,
      shippedAt: now,
      carrier: null,
      tracking: null,
      units: 1,
      labelCostCents: null,
      currency: 'USD',
    },
  ],
  [
    'time_entry.approved.v1',
    'crew',
    {
      siteId: key,
      weekStart: day,
      entries: [
        {
          personId: key,
          workDate: day,
          laborClassId: null,
          jobId: null,
          regular: 800,
          overtime: 0,
          doubleTime: 0,
        },
      ],
    },
  ],
  [
    'invoice.paid.v1',
    'ledger',
    {
      invoiceId: key,
      customerId: key,
      amountPaidCents: '100',
      balanceCents: '0',
      currency: 'USD',
      paidAt: now,
      sourceRefs: [],
    },
  ],
  ['deal.won.v1', 'crm', { dealId: key, boardId: key, customerId: null }],
] as const;

import { workflowContracts } from '@kitstak/contracts';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { publishWorkflow, deliverWorkflow, claimDealOrder, DealOrderConflict, type Executor } from '../src';

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'claims only the latest matching win for WMS, rolls back, supersedes and refuses replay',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const org = randomUUID(),
      deal = randomUUID(),
      board = randomUUID(),
      customer = randomUUID();
    const win = workflowContracts['deal.won.v1'].schema.parse({
      type: 'deal.won.v1',
      source: 'crm',
      eventId: randomUUID(),
      entityType: 'deal',
      entityId: deal,
      tenantId: org,
      occurredAt: now,
      actorId: null,
      entityVersion: null,
      payload: { dealId: deal, boardId: board, customerId: customer },
    });
    const latest = { ...win, eventId: randomUUID() };
    try {
      await drizzle(pool).transaction(async (tx) => {
        await tx.execute(
          sql`insert into core.organization(id,name,slug,created_at) values(${org},'Order',${'order-' + org},now())`,
        );
        expect(await claimDealOrder(tx, org, deal, board, customer)).toBeNull();
        await publishWorkflow(tx, org, 'crm', win);
        await publishWorkflow(tx, org, 'crm', latest);
        expect(await claimDealOrder(tx, randomUUID(), deal, board, customer)).toBeNull();
        await expect(claimDealOrder(tx, org, deal, randomUUID(), customer)).rejects.toBeInstanceOf(
          DealOrderConflict,
        );
        await expect(claimDealOrder(tx, org, deal, board, randomUUID())).rejects.toBeInstanceOf(
          DealOrderConflict,
        );
        await tx.execute(
          sql`update core.event_deliveries set parked_at=now() where org_id=${org} and event_id=${latest.eventId} and consumer='wms'`,
        );
        await expect(claimDealOrder(tx, org, deal, board, customer)).rejects.toBeInstanceOf(
          DealOrderConflict,
        );
        await tx.execute(
          sql`update core.event_deliveries set parked_at=null,available_at=now()+interval '1 day' where org_id=${org} and event_id=${latest.eventId} and consumer='wms'`,
        );
        await expect(claimDealOrder(tx, org, deal, board, customer)).rejects.toBeInstanceOf(
          DealOrderConflict,
        );
        await tx.execute(
          sql`update core.event_deliveries set available_at=now() where org_id=${org} and event_id=${latest.eventId} and consumer='wms'`,
        );
        await expect(
          tx.transaction(async (inner) => {
            expect(await claimDealOrder(inner, org, deal, board, customer)).toBe(latest.eventId);
            throw new Error('link failed');
          }),
        ).rejects.toThrow('link failed');
        const done = async () =>
          (
            await tx.execute(
              sql`select event_id,consumer,reason from core.event_deliveries where org_id=${org} and processed_at is not null order by reason nulls last`,
            )
          ).rows;
        expect(await done()).toEqual([]);
        expect(await claimDealOrder(tx, org, deal, board, customer)).toBe(latest.eventId);
        await expect(claimDealOrder(tx, org, deal, board, customer)).rejects.toBeInstanceOf(
          DealOrderConflict,
        );
        expect(await done()).toEqual([
          { event_id: win.eventId, consumer: 'wms', reason: 'superseded_win' },
          { event_id: latest.eventId, consumer: 'wms', reason: null },
        ]);
        await tx.execute(sql`delete from core.organization where id=${org}`);
      });
    } finally {
      await pool.end();
    }
  },
);
const yes = async () => ({ allow: true as const });
const denied =
  (code: string, layer = 'entitlement') =>
  async () => ({ allow: false as const, layer, code });
for (const [type, source, payload] of cases) {
  const contract = workflowContracts[type];
  const org = randomUUID();
  const input = contract.schema.parse({
    type,
    source,
    payload,
    eventId: randomUUID(),
    tenantId: org,
    actorId: null,
    entityType: type.split('.')[0],
    entityId: type === 'time_entry.approved.v1' ? key + ':' + day : key,
    occurredAt: now,
    entityVersion: 1,
  });
  it(type + ' checks the source and workspace before publishing', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ id: input.eventId }] })
      .mockResolvedValueOnce({ rows: contract.consumers.map((consumer) => ({ consumer })) });
    const db: Executor = { execute, transaction: (fn) => fn(db) };
    await expect(publishWorkflow(db, org, 'portal', input)).rejects.toThrow();
    await expect(publishWorkflow(db, randomUUID(), source, input)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(await publishWorkflow(db, org, source, input)).toBe('published');
    expect(execute).toHaveBeenCalledTimes(2);
    execute
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: contract.consumers.map((consumer) => ({ consumer })) });
    expect(await publishWorkflow(db, org, source, input)).toBe('duplicate');
    expect(execute).toHaveBeenCalledTimes(4);
  });
  it(type + ' rejects a partial or misrouted fan-out inside the transaction', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{ id: input.eventId }])
      .mockResolvedValueOnce(contract.consumers.map(() => ({ consumer: 'unknown' })));
    const db: Executor = { execute, transaction: (fn) => fn(db) };
    await expect(publishWorkflow(db, org, source, input)).rejects.toThrow('Incomplete');
  });
  it(type + ' checks plan and permission decisions under the lease', async () => {
    const row = {
      id: input.eventId,
      body: input,
      entity_id: input.entityId,
      attempts: 0,
      expired: false,
      reason: '',
    };
    const execute = vi.fn().mockResolvedValue({ rows: [row] });
    const db: Executor = { execute, transaction: (fn) => fn(db) };
    const handle = vi.fn(async () => {});
    const consumer = contract.consumers[0];
    const run = (permit: Parameters<typeof deliverWorkflow>[4]) =>
      deliverWorkflow(db, org, type, consumer, permit, handle);
    expect(await run(denied('plan.locked', 'permission'))).toBe('held');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(await run(denied('plan.read_only'))).toBe('held');
    expect(await run(denied('plan.locked'))).toBe('skipped');
    row.expired = true;
    expect(await run(denied('plan.read_only'))).toBe('skipped');
    row.reason = 'plan.read_only';
    expect(await run(denied('permission.denied', 'permission'))).toBe('held');
    expect(await run(yes)).toBe('skipped');
    expect(handle).not.toHaveBeenCalled();
    row.expired = false;
    const gate = vi.fn(yes);
    expect(await run(gate)).toBe('delivered');
    expect(gate).toHaveBeenCalledWith(db, org, consumer, input);
    expect(handle).toHaveBeenCalledTimes(1);
  });
  it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
    type + ' parks the fifth failed attempt and replays in order without repeating sibling effects',
    async () => {
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);
      const actor = { orgId: org, userId: randomUUID() };
      const next = { ...input, eventId: randomUUID(), entityVersion: 2 };
      const first = contract.consumers[0],
        second = contract.consumers[1];
      try {
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Replay',${'replay-' + org},now())`,
          );
          await tx.execute(
            sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at) values(${actor.userId},'Operator',${actor.userId + '@example.invalid'},true,now(),now())`,
          );
          await tx.execute(
            sql`insert into core.member(id,organization_id,user_id,role,created_at) values(${randomUUID()},${org},${actor.userId},'owner',now())`,
          );
          await tx.execute(
            sql`create temp table workflow_effects(consumer text,version int,primary key(consumer,version)) on commit drop`,
          );
          await publishWorkflow(tx, org, source, input);
          await publishWorkflow(tx, org, source, next);
          const commit =
            (consumer: string) => async (inner: Executor, event: { entityVersion: number | null }) => {
              await inner.execute(
                sql`insert into workflow_effects values(${consumer},${event.entityVersion})`,
              );
            };
          for (let attempt = 1; attempt <= 5; attempt++) {
            expect(
              await deliverWorkflow(tx, org, type, first, yes, async (inner, e) => {
                await commit(first)(inner, e);
                throw Error('synthetic failure after write');
              }),
            ).toBe(attempt === 5 ? 'parked' : 'retry');
            expect(await deliverWorkflow(tx, org, type, first, yes, commit(first))).toBe('empty');
            if (attempt < 5)
              await tx.execute(
                sql`update core.event_deliveries set available_at=now() where org_id=${org} and event_id=${input.eventId} and consumer=${first}`,
              );
          }
          expect((await tx.execute(sql`select * from workflow_effects`)).rows).toEqual([]);
          for (const version of [1, 2]) {
            expect(await deliverWorkflow(tx, org, type, second, yes, commit(second))).toBe('delivered');
            expect(
              (
                await tx.execute(
                  sql`select max(version) as latest from workflow_effects where consumer=${second}`,
                )
              ).rows[0]?.latest,
            ).toBe(version);
          }
          const failures = await failedDeliveries(tx, actor);
          expect(failures).toMatchObject([{ id: input.eventId, consumer: first, attempts: 5 }]);
          const parked = failures[0]!.parked;
          expect(await recoverDelivery(tx, actor, input.eventId, parked, second)).toBe(false);
          expect(await recoverDelivery(tx, actor, input.eventId, parked, first)).toBe(true);
          expect(await recoverDelivery(tx, actor, input.eventId, parked, first)).toBe(false);
          for (const version of [1, 2]) {
            expect(await deliverWorkflow(tx, org, type, first, yes, commit(first))).toBe('delivered');
            expect(
              (
                await tx.execute(
                  sql`select max(version) as latest from workflow_effects where consumer=${first}`,
                )
              ).rows[0]?.latest,
            ).toBe(version);
          }
          for (const consumer of [first, second])
            expect(await deliverWorkflow(tx, org, type, consumer, yes, commit(consumer))).toBe('empty');
          expect((await tx.execute(sql`select * from workflow_effects`)).rows).toHaveLength(4);
          expect(
            (
              await tx.execute(
                sql`select attempts from core.event_recoveries where org_id=${org} and actor_id=${actor.userId}`,
              )
            ).rows,
          ).toEqual([{ attempts: 5 }]);
          await tx.execute(sql`delete from core.organization where id=${org}`);
          await tx.execute(sql`delete from core."user" where id=${actor.userId}`);
        });
      } finally {
        await pool.end();
      }
    },
  );
  it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
    type + ' fans out once and isolates retries',
    async () => {
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);
      try {
        await db.transaction(async (tx) => {
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Workflow QA',${'workflow-' + org},now())`,
          );
          // Simulate a delivery policy rejecting the second statement. Even a
          // caller that catches the failure must never commit an orphan event.
          const interrupted: Executor = {
            execute: () => {
              throw Error('Outside the savepoint');
            },
            transaction: (fn) =>
              tx.transaction(async (inner) => {
                let count = 0;
                return fn({
                  transaction: (nested) => nested(inner),
                  execute: async (query) => {
                    if (++count === 2) throw Error('Delivery denied');
                    return inner.execute(query);
                  },
                });
              }),
          };
          await expect(publishWorkflow(interrupted, org, source, input)).rejects.toThrow('Delivery denied');
          expect(
            (await tx.execute(sql`select id from core.event_outbox where id=${input.eventId}`)).rows,
          ).toHaveLength(0);
          expect(await publishWorkflow(tx, org, source, input)).toBe('published');
          expect(await publishWorkflow(tx, org, source, input)).toBe('duplicate');
          await expect(publishWorkflow(tx, org, source, { ...input, entityVersion: 2 })).rejects.toThrow(
            'Conflicting',
          );
          const handle = vi.fn(async () => {});
          const first = contract.consumers[0];
          expect(await deliverWorkflow(tx, randomUUID(), type, first, yes, handle)).toBe('empty');
          expect(await deliverWorkflow(tx, org, type, first, denied('plan.read_only'), handle)).toBe('held');
          expect(
            await deliverWorkflow(tx, org, type, first, yes, async (inner) => {
              await inner.execute(sql`update core.organization set name='failed' where id=${org}`);
              throw Error('rollback');
            }),
          ).toBe('retry');
          expect(
            (await tx.execute(sql`select name from core.organization where id=${org}`)).rows[0]?.name,
          ).toBe('Workflow QA');
          expect(await deliverWorkflow(tx, org, type, first, yes, handle)).toBe('empty');
          for (const consumer of [...contract.consumers].reverse()) {
            if (consumer === first)
              await tx.execute(
                sql`update core.event_deliveries set available_at=now() where org_id=${org} and event_id=${input.eventId}`,
              );
            expect(await deliverWorkflow(tx, org, type, consumer, yes, handle)).toBe('delivered');
            expect(await deliverWorkflow(tx, org, type, consumer, yes, handle)).toBe('empty');
          }
          expect(handle).toHaveBeenCalledTimes(contract.consumers.length);
          const next = { ...input, eventId: randomUUID() };
          await publishWorkflow(tx, org, source, next);
          expect(await deliverWorkflow(tx, org, type, first, denied('plan.locked'), handle)).toBe('skipped');
          const second = contract.consumers[1];
          expect(await deliverWorkflow(tx, org, type, second, denied('plan.read_only'), handle)).toBe('held');
          await tx.execute(
            sql`update core.event_outbox set created_at=now()-interval '30 days' where org_id=${org} and id=${next.eventId}`,
          );
          expect(await deliverWorkflow(tx, org, type, second, yes, handle)).toBe('skipped');
          expect(await deliverWorkflow(tx, org, type, second, yes, handle)).toBe('empty');
          expect(handle).toHaveBeenCalledTimes(contract.consumers.length);
          // Already processed destinations still count. A retry must never recreate
          // missing receipts, which could repeat a committed business operation.
          expect(await publishWorkflow(tx, org, source, input)).toBe('duplicate');
          await tx.execute(
            sql`insert into core.event_deliveries(org_id,event_id,consumer) values(${org},${input.eventId},'extra')`,
          );
          await expect(publishWorkflow(tx, org, source, input)).rejects.toThrow('Incomplete');
          await tx.execute(
            sql`delete from core.event_deliveries where org_id=${org} and event_id=${input.eventId} and consumer='extra'`,
          );
          await tx.execute(
            sql`delete from core.event_deliveries where org_id=${org} and event_id=${input.eventId} and consumer=${first}`,
          );
          await expect(publishWorkflow(tx, org, source, input)).rejects.toThrow('Incomplete');
          expect(await deliverWorkflow(tx, org, type, first, yes, handle)).toBe('empty');
          await tx.execute(
            sql`insert into core.event_deliveries(org_id,event_id,consumer) values(${org},${input.eventId},'unexpected')`,
          );
          await expect(publishWorkflow(tx, org, source, input)).rejects.toThrow('Incomplete');
          await tx.execute(sql`delete from core.organization where id=${org}`);
        });
      } finally {
        await pool.end();
      }
    },
  );
}
