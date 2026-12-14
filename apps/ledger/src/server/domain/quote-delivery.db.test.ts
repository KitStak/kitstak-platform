import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { publishPricing } from '@kitstak/events';
import { createTestOrg, databaseReady, TEST_DATABASE_URL } from '@/test/db';
import { recordQuoteApproval } from './quote-delivery';
it.skipIf(!(await databaseReady()))(
  'the guarded Ledger role records an accepted CRM approval once and never invoices',
  async () => {
    const org = await createTestOrg('pricing');
    const pool = new Pool({ connectionString: TEST_DATABASE_URL });
    const db = drizzle(pool);
    const o = org.orgId,
      c = randomUUID(),
      id = randomUUID();
    try {
      await pool.query("insert into core.customers(id,org_id,code,name) values($1,$2,'PRICING','Pricing')", [
        c,
        o,
      ]);
      await pool.query(
        "insert into ledger.estimates(id,org_id,number,status,customer_id,issue_date,total_cents,subtotal_cents) values($1,$2,'QA16','accepted',$3,current_date,57250,57250)",
        [id, o, c],
      );
      const approval = {
        ledgerEstimateId: id,
        quoteId: randomUUID(),
        customerId: c,
        dealId: randomUUID(),
        currency: 'USD',
        approvedAmountCents: '57250',
      };
      await publishPricing(db, o, randomUUID(), approval);
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local role ledger_app`);
        const run = (permit = true) => recordQuoteApproval(tx, o, id, async () => permit);
        expect(await run()).toBe('empty');
        await tx.execute(sql`select set_config('ledger.org_id',${o},true)`);
        expect(await run(false)).toBe('held');
        expect(await run()).toBe('delivered');
        expect(await run()).toBe('empty');
      });
      // A replay of this quote is harmless. Another quote cannot borrow its receipt.
      await publishPricing(db, o, randomUUID(), approval);
      await publishPricing(db, o, randomUUID(), { ...approval, quoteId: randomUUID() });
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local role ledger_app`);
        await tx.execute(sql`select set_config('ledger.org_id',${o},true)`);
        const run = () => recordQuoteApproval(tx, o, id, async () => true);
        expect(await run()).toBe('delivered');
        expect(await run()).toBe('retry');
      });
      expect(
        (await pool.query('select verb from ledger.activity where org_id=$1 and entity_id=$2', [o, id])).rows,
      ).toEqual([{ verb: 'estimate.quote_approved' }]);
      expect(
        (
          await pool.query('select status,invoice_id from ledger.estimates where org_id=$1 and id=$2', [
            o,
            id,
          ])
        ).rows,
      ).toEqual([{ status: 'accepted', invoice_id: null }]);
    } finally {
      await pool.end();
      await org.destroy();
    }
  },
);
