import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { it, expect } from 'vitest';
import { deliverBill, publishBill, retryParkedBill } from '../src';

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'publishes in the caller transaction and fences tenant, retries and replay',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);
    const org = randomUUID(),
      other = randomUUID();
    const input = {
      tenantId: org,
      actorId: null,
      entityVersion: 1,
      payload: {
        billId: 'bill',
        billNumber: 'B1',
        customerId: 'client',
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        totalCents: 123,
      },
    };
    await expect(
      publishBill(db, { ...input, payload: { ...input.payload, totalCents: 1.5 } }),
    ).rejects.toThrow();
    expect((await pool.query('select 1 from core.event_outbox where org_id=$1', [org])).rowCount).toBe(0);
    const yes = async () => true;
    const handle = async () => {};
    try {
      await pool.query(
        "insert into core.organization(id,name,slug,created_at) values($1,'Event QA',$2,now())",
        [org, 'event-' + org],
      );
      await expect(
        db.transaction(async (tx) => {
          await publishBill(tx, input);
          throw Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(await deliverBill(db, org, yes, handle)).toBe('empty');
      const id = await publishBill(db, input);
      expect(await deliverBill(db, other, yes, handle)).toBe('empty');
      expect(await deliverBill(db, org, async () => false, handle)).toBe('held');
      for (let i = 1; i <= 5; i++) {
        expect(
          await deliverBill(db, org, yes, async (tx) => {
            await tx.execute(sql`update core.organization set name='rollback' where id=${org}::uuid`);
            throw Error('private detail');
          }),
        ).toBe(i === 5 ? 'parked' : 'retry');
        expect(await deliverBill(db, org, yes, handle)).toBe('empty');
        await pool.query('update core.event_deliveries set available_at=now() where event_id=$1', [id]);
      }
      expect((await pool.query('select name from core.organization where id=$1', [org])).rows[0].name).toBe(
        'Event QA',
      );
      expect(await retryParkedBill(db, other, id)).toBe(false);
      expect(await retryParkedBill(db, org, id)).toBe(true);
      const results = await Promise.all([
        deliverBill(db, org, yes, handle),
        deliverBill(db, org, yes, handle),
      ]);
      expect(results.sort()).toEqual(['delivered', 'empty']);
      expect(await retryParkedBill(db, org, id)).toBe(false);
      const bad = await publishBill(db, input);
      await pool.query("update core.event_outbox set body='{}' where id=$1", [bad]);
      expect(await deliverBill(db, org, yes, handle)).toBe('parked');
    } finally {
      await pool.query('delete from core.organization where id=$1', [org]).finally(() => pool.end());
    }
  },
  30000,
);
