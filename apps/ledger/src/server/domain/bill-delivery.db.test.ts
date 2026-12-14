import { it, expect } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { deliverBill, publishBill, publishBillChange } from '@kitstak/events';
import { emitLedgerEvent } from '@kitstak/ledger-bridge';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from '@/test/db';

it.skipIf(!(await databaseReady()))(
  'hands an event to the restricted Ledger inbox once in the intended workspace',
  async () => {
    const org = await createTestOrg('delivery');
    const pool = new Pool({ connectionString: TEST_DATABASE_URL });
    const db = drizzle(pool);
    try {
      const id = await publishBill(db, {
        tenantId: org.orgId,
        actorId: null,
        entityVersion: 1,
        payload: {
          billId: 'probe',
          billNumber: 'B1',
          customerId: 'client',
          periodStart: '2026-10-01',
          periodEnd: '2026-10-31',
          totalCents: 123,
        },
      });
      const next = await publishBillChange(
        db,
        org.orgId,
        { id: 'probe', billNumber: 'B1', change: 'approved' },
        new Date(),
      );
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local role ledger_app`);
        expect(
          (await tx.execute(sql`select id from core.event_outbox where id=${id}::uuid`)).rows,
        ).toHaveLength(0);
        await tx.execute(sql`select set_config('ledger.org_id',${org.orgId},true)`);
        const run = () =>
          deliverBill(
            tx,
            org.orgId,
            async () => true,
            async (inner, event) => {
              if (
                !(await emitLedgerEvent(inner, {
                  orgId: org.orgId,
                  kind: event.type === 'warehouse_bill.sent.v1' ? 'wms_bill_sent' : 'wms_bill_changed',
                  targetId: event.entityId,
                  payload: { eventId: event.eventId },
                }))
              )
                throw Error('Inbox unavailable');
            },
          );
        expect(await run()).toBe('delivered');
        expect(await run()).toBe('delivered');
        expect(await run()).toBe('empty');
        expect(
          (await tx.execute(sql`select id from core.event_outbox where id=${next}::uuid`)).rows,
        ).toHaveLength(1);
      });
      expect(
        await org.query(
          "select target_id from ledger.bridge_events where org_id=$1 and payload->>'eventId'=$2",
          [org.orgId, id],
        ),
      ).toEqual([{ target_id: 'probe' }]);
    } finally {
      await pool.end();
      await org.destroy();
    }
  },
);
