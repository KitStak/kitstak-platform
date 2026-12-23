import { randomUUID } from 'node:crypto';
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

import { workflowContracts, workflowRoutes } from '@kitstak/contracts';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { publishFact, publishWorkflow, deliverWorkflow, reconcileSignalAccess } from '../src';
const yes = async () => true;
const routes: Record<string, readonly string[] | undefined> = workflowRoutes;
const withDb = it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB);
const rollback = new Error('rollback');
/** A workspace entitled to `modules`, inside a transaction that is always rolled back. */
async function scratch(
  modules: readonly string[],
  run: (
    tx: Parameters<Parameters<ReturnType<typeof drizzle>['transaction']>[0]>[0],
    org: string,
  ) => Promise<void>,
) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const org = randomUUID();
  try {
    await expect(
      drizzle(pool).transaction(async (tx) => {
        await tx.execute(
          sql`insert into core.organization(id,name,slug,created_at) values(${org},'Workflow QA',${'workflow-' + org},now())`,
        );
        for (const module of modules)
          await tx.execute(
            sql`insert into core.entitlements(id,org_id,module,status,source) values(${randomUUID()},${org},${module},'active','manual')`,
          );
        await run(tx, org);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  } finally {
    await pool.end();
  }
}
for (const [type, source, payload] of cases) {
  const contract = workflowContracts[type];
  const live = routes[type] ?? [];
  const entityId = type === 'time_entry.approved.v1' ? key + ':' + day : key;
  const envelope = (org: string) =>
    contract.schema.parse({
      type,
      source,
      payload,
      eventId: randomUUID(),
      tenantId: org,
      actorId: null,
      entityType: type.split('.')[0],
      entityId,
      occurredAt: now,
      entityVersion: 1,
    });
  if (!live.length) {
    it(type + ' has no live route and cannot be published or delivered', async () => {
      const org = randomUUID();
      const execute = vi.fn();
      await expect(publishWorkflow({ execute }, org, source, envelope(org))).rejects.toThrow('not live');
      await expect(
        deliverWorkflow(
          { execute, transaction: vi.fn() },
          org,
          type,
          contract.consumers[0],
          yes,
          async () => {},
        ),
      ).rejects.toThrow('Invalid workflow route');
      expect(execute).not.toHaveBeenCalled();
    });
    continue;
  }
  it(type + ' checks the source and workspace before publishing', async () => {
    const org = randomUUID();
    const input = envelope(org);
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: live.map((module) => ({ module })) })
      .mockResolvedValue({ rows: [{ id: input.eventId }] });
    await expect(publishWorkflow({ execute }, org, 'portal', input)).rejects.toThrow();
    await expect(publishWorkflow({ execute }, randomUUID(), source, input)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(await publishWorkflow({ execute }, org, source, input)).toBe('published');
  });
  it(type + ' publishes nothing for a record that does not fit the contract', async () => {
    const execute = vi.fn();
    expect(
      await publishFact({ execute }, randomUUID(), type, {
        actorId: null,
        entityId: 'another record',
        entityVersion: 1,
        payload: payload as never,
      }),
    ).toBe('invalid');
    expect(execute).not.toHaveBeenCalled();
  });
  withDb(type + ' reaches only live destinations the workspace has', async () => {
    await scratch([], async (tx, org) => {
      expect(await publishWorkflow(tx, org, source, envelope(org))).toBe('skipped');
      expect((await tx.execute(sql`select from core.event_outbox where org_id=${org}`)).rows).toHaveLength(0);
      await tx.execute(
        sql`insert into core.entitlements(id,org_id,module,status,source,revoked_at) values(${randomUUID()},${org},${live[0]},'active','manual',now())`,
      );
      expect(await publishWorkflow(tx, org, source, envelope(org))).toBe('skipped');
    });
    // Every contract consumer is entitled; only the live ones get a delivery.
    await scratch(contract.consumers, async (tx, org) => {
      const input = envelope(org);
      expect(await publishWorkflow(tx, org, source, input)).toBe('published');
      const sent = await tx.execute(
        sql`select consumer from core.event_deliveries where org_id=${org} and event_id=${input.eventId} order by consumer`,
      );
      expect(sent.rows.map((r) => r.consumer)).toEqual([...live].sort());
    });
  });
  withDb(type + ' fans out once and isolates retries', async () => {
    await scratch(live, async (tx, org) => {
      const input = envelope(org);
      expect(await publishWorkflow(tx, org, source, input)).toBe('published');
      expect(await publishWorkflow(tx, org, source, input)).toBe('duplicate');
      await expect(publishWorkflow(tx, org, source, { ...input, entityVersion: 2 })).rejects.toThrow(
        'Conflicting',
      );
      const handle = vi.fn(async () => {});
      const first = live[0] as (typeof contract.consumers)[number];
      expect(await deliverWorkflow(tx, randomUUID(), type, first, yes, handle)).toBe('empty');
      expect(await deliverWorkflow(tx, org, type, first, async () => false, handle)).toBe('held');
      expect(
        await deliverWorkflow(tx, org, type, first, yes, async (inner) => {
          await inner.execute(sql`update core.organization set name='failed' where id=${org}`);
          throw Error('rollback');
        }),
      ).toBe('retry');
      expect((await tx.execute(sql`select name from core.organization where id=${org}`)).rows[0]?.name).toBe(
        'Workflow QA',
      );
      expect(await deliverWorkflow(tx, org, type, first, yes, handle)).toBe('empty');
      for (const consumer of [...live].reverse() as (typeof contract.consumers)[number][]) {
        if (consumer === first)
          await tx.execute(
            sql`update core.event_deliveries set available_at=now() where org_id=${org} and event_id=${input.eventId}`,
          );
        expect(await deliverWorkflow(tx, org, type, consumer, yes, handle)).toBe('delivered');
        expect(await deliverWorkflow(tx, org, type, consumer, yes, handle)).toBe('empty');
      }
      expect(handle).toHaveBeenCalledTimes(live.length);
    });
  });
  withDb(type + ' folds a waiting burst into one reread and parks after five failures', async () => {
    await scratch(live, async (tx, org) => {
      const consumer = live[0] as (typeof contract.consumers)[number];
      const sent = [envelope(org), envelope(org), envelope(org)];
      for (const e of sent) expect(await publishWorkflow(tx, org, source, e)).toBe('published');
      // A body that no longer fits is not closed by a neighbor's reread.
      await tx.execute(
        sql`update core.event_outbox set body=body-'payload' where org_id=${org} and id=${sent[1]!.eventId}`,
      );
      const handle = vi.fn(async () => {});
      expect(await deliverWorkflow(tx, org, type, consumer, yes, handle, { fold: true })).toBe('delivered');
      expect(handle).toHaveBeenCalledTimes(1);
      const state = await tx.execute(
        sql`select e.id,d.processed_at is not null as closed from core.event_deliveries d join core.event_outbox e on e.id=d.event_id
            where d.org_id=${org} and d.consumer=${consumer} and e.kind=${type} order by e.sequence_no`,
      );
      expect(state.rows.map((r) => r.closed)).toEqual([true, false, true]);
      expect(await deliverWorkflow(tx, org, type, consumer, yes, handle, { fold: true })).toBe('parked');
      expect(await deliverWorkflow(tx, org, type, consumer, yes, handle, { fold: true })).toBe('empty');
      const failing = envelope(org);
      await tx.execute(sql`delete from core.event_outbox where org_id=${org} and kind=${type}`);
      await publishWorkflow(tx, org, source, failing);
      const outcomes: string[] = [];
      for (let i = 0; i < 5; i++) {
        outcomes.push(
          await deliverWorkflow(tx, org, type, consumer, yes, async () => {
            throw Error('down');
          }),
        );
        await tx.execute(
          sql`update core.event_deliveries set available_at=now() where org_id=${org} and consumer=${consumer}`,
        );
      }
      expect(outcomes).toEqual(['retry', 'retry', 'retry', 'retry', 'parked']);
      expect(await deliverWorkflow(tx, org, type, consumer, yes, handle)).toBe('empty');
    });
  });
  const access = live.find((c) => c === 'pulse' || c === 'projects');
  it.skipIf(!access || (!process.env.DATABASE_URL && !process.env.REQUIRE_DB))(
    type + ' follows the consumer access rule at delivery (D5)',
    async () => {
      await scratch(live, async (tx, org) => {
        const consumer = access as 'pulse' | 'projects';
        const state = async (id: string) =>
          (
            await tx.execute(
              sql`select reason,processed_at is not null as closed from core.event_deliveries where event_id=${id} and consumer=${consumer}`,
            )
          ).rows[0];
        const handle = vi.fn(async () => {});
        const held = envelope(org);
        await publishWorkflow(tx, org, source, held);
        await reconcileSignalAccess(tx, org, consumer, 'read_only');
        expect(await state(held.eventId)).toEqual({ reason: 'access_held', closed: false });
        // Thirty days at view only: closed without running, and never delivered late.
        await tx.execute(
          sql`update core.event_deliveries set available_at=now()-interval '31 days' where event_id=${held.eventId}`,
        );
        expect(await deliverWorkflow(tx, org, type, consumer as never, yes, handle)).toBe('empty');
        await reconcileSignalAccess(tx, org, consumer, 'read_only');
        expect(await state(held.eventId)).toEqual({ reason: 'hold_expired', closed: true });
        const resumed = envelope(org);
        await tx.execute(sql`delete from core.event_outbox where org_id=${org} and kind=${type}`);
        await publishWorkflow(tx, org, source, resumed);
        await reconcileSignalAccess(tx, org, consumer, 'read_only');
        await reconcileSignalAccess(tx, org, consumer, 'full');
        expect(await state(resumed.eventId)).toEqual({ reason: null, closed: false });
        expect(await deliverWorkflow(tx, org, type, consumer as never, yes, handle)).toBe('delivered');
        const locked = envelope(org);
        await tx.execute(sql`delete from core.event_outbox where org_id=${org} and kind=${type}`);
        await publishWorkflow(tx, org, source, locked);
        await reconcileSignalAccess(tx, org, consumer, 'locked');
        expect(await state(locked.eventId)).toEqual({ reason: 'access_locked', closed: true });
        expect(handle).toHaveBeenCalledTimes(1);
      });
    },
  );
}
