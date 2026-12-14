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

import { workflowContracts } from '@kitstak/contracts';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { publishWorkflow, deliverWorkflow } from '../src';
const yes = async () => true;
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
    const execute = vi.fn().mockResolvedValue({ rows: contract.consumers.map((consumer) => ({ consumer })) });
    await expect(publishWorkflow({ execute }, org, 'portal', input)).rejects.toThrow();
    await expect(publishWorkflow({ execute }, randomUUID(), source, input)).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(await publishWorkflow({ execute }, org, source, input)).toBe('published');
  });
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
          expect(await publishWorkflow(tx, org, source, input)).toBe('published');
          expect(await publishWorkflow(tx, org, source, input)).toBe('duplicate');
          await expect(publishWorkflow(tx, org, source, { ...input, entityVersion: 2 })).rejects.toThrow(
            'Conflicting',
          );
          const handle = vi.fn(async () => {});
          const first = contract.consumers[0];
          expect(await deliverWorkflow(tx, randomUUID(), type, first, yes, handle)).toBe('empty');
          expect(await deliverWorkflow(tx, org, type, first, async () => false, handle)).toBe('held');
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
          await tx.execute(sql`delete from core.organization where id=${org}`);
        });
      } finally {
        await pool.end();
      }
    },
  );
}
