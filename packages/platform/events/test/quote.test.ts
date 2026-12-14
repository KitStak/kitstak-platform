import { it, expect, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { publishPricing, receivePricing } from '../src';
it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'rolls back approval, fences customers by org and retries a failed delivery exactly once',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool),
      org = randomUUID(),
      actor = randomUUID();
    const payload = {
      quoteId: randomUUID(),
      ledgerEstimateId: randomUUID(),
      customerId: randomUUID(),
      dealId: randomUUID(),
      currency: 'USD',
      approvedAmountCents: '57250',
    };
    const handle = vi.fn(async () => {});
    const send = (enabled = true, target = org) =>
      receivePricing(db, target, payload.ledgerEstimateId, async () => enabled, handle);
    try {
      await pool.query(
        "insert into core.organization(id,name,slug,created_at) values($1,'Quote QA',$2,now())",
        [org, 'quote-' + org],
      );
      await expect(
        db.transaction(async (tx) => {
          await publishPricing(tx, org, actor, payload);
          throw new Error('cancel');
        }),
      ).rejects.toThrow('cancel');
      expect(await send()).toBe('empty');
      await expect(
        publishPricing(db, org, actor, { ...payload, approvedAmountCents: '2.40' }),
      ).rejects.toThrow();
      const id = await publishPricing(db, org, actor, payload);
      expect(await send(false)).toBe('held');
      expect(await send(true, randomUUID())).toBe('empty');
      expect(handle).not.toHaveBeenCalled();
      handle.mockRejectedValueOnce(new Error('failed'));
      expect(await send()).toBe('retry');
      expect(await send()).toBe('empty');
      await pool.query(
        'update core.event_deliveries set available_at=now() where event_id=$1 and org_id=$2',
        [id, org],
      );
      expect((await Promise.all([send(), send()])).sort()).toEqual(['delivered', 'empty']);
      expect(await send()).toBe('empty');
      expect(handle).toHaveBeenCalledTimes(2);
      const next = await publishPricing(db, org, actor, { ...payload, quoteId: randomUUID() });
      for (let i = 1; i <= 5; i++) {
        handle.mockRejectedValueOnce(new Error('changed'));
        await pool.query(
          'update core.event_deliveries set available_at=now() where org_id=$1 and event_id=$2',
          [org, next],
        );
        expect(await send()).toBe(i === 5 ? 'parked' : 'retry');
      }
      expect(await send()).toBe('empty');
    } finally {
      await pool.query('delete from core.event_outbox where org_id=$1', [org]);
      await pool.query('delete from core.organization where id=$1', [org]);
      await pool.end();
    }
  },
);
