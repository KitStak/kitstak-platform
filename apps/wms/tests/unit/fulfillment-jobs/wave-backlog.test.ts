/**
 * F-232: a wave over a backlog must fit in one transaction. The facts of the orders are read in
 * batches, a wave takes a limited number of orders, and the scheduler goes on with the rest.
 */
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobTypeSettingsSchema } from '@/lib/domain-types';
import type { AppDb } from '@/server/api/db';
import * as schema from '@/server/db/schema';
import { orderFacts, ordersFacts } from '@/server/domain/facts';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import {
  MAX_ORDERS_PER_WAVE,
  runWave,
  selectCandidates,
  summarize,
  takeForWave,
} from '@/server/repositories/waves-run';
import { runDueWaveRules } from '@/server/scheduler/tasks/wave-rules';
import { mapSeq } from '@/server/db/sql';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const DUE = '2026-12-02T14:30:00.000Z';
const NOW = new Date('2026-12-02T14:31:00.000Z');

let w: World;
let typeId: string;
beforeEach(async () => {
  w = await createWorld();
  typeId = await addType('Any order', 'All');
});
afterEach(() => w.close());

async function addType(code: string, orderScope: string): Promise<string> {
  const settings = jobTypeSettingsSchema.parse(orderScope === 'All' ? {} : { orderScope });
  return (
    await w.db
      .insert(schema.jobTypes)
      .values({ code, description: code, warehouseId: w.warehouseId, operationType: 'Picking', settings })
      .returning()
  )[0].id;
}

async function addRule(name: string, nextRunAt = DUE, jobTypeIds = [typeId]) {
  return (
    await w.db
      .insert(schema.waveRules)
      .values({
        ruleSeq: name.length + 100,
        name,
        warehouseId: w.warehouseId,
        operationType: 'Picking',
        jobTypeIds,
        filters: [],
        orderBy: [],
        scheduleDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        scheduleTimes: ['09:30'],
        nextRunAt,
      } as typeof schema.waveRules.$inferInsert)
      .returning()
  )[0];
}

/** `n` plain orders of one unit, written straight to the tables so a backlog is quick to make. */
async function backlog(n: number, status: 'Open' | 'Shortage' = 'Open'): Promise<string[]> {
  const model = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
  const order = (
    await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, model.id))
  )[0];
  const line = (
    await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, model.id))
  )[0];
  const ids = [model.id, ...Array.from({ length: n - 1 }, () => crypto.randomUUID())];
  await w.db
    .insert(schema.shipmentOrders)
    .values(
      ids.slice(1).map((id, i) => ({ ...order, id, code: `${order.code}-${i}`, storeOrderNumber: null })),
    );
  await w.db
    .insert(schema.orderLines)
    .values(ids.slice(1).map((orderId) => ({ ...line, id: crypto.randomUUID(), orderId })));
  if (status !== 'Open') await w.db.update(schema.shipmentOrders).set({ status });
  return ids;
}

const ruleRow = async (id: string) =>
  (await w.db.select().from(schema.waveRules).where(eq(schema.waveRules.id, id)))[0];
const waves = async () => await w.db.select().from(schema.waves).orderBy(asc(schema.waves.runAt));

describe('reading the orders of a wave', () => {
  it('makes the same number of reads for 3 orders and for 60', async () => {
    const rule = await addRule('Reads');
    const reads = async () => {
      const spy = vi.spyOn(w.db as AppDb, 'select');
      const found = (await selectCandidates(w.db, rule, NOW)).length;
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return { found, n };
    };
    await backlog(3);
    const few = await reads();
    await backlog(57);
    const many = await reads();
    expect([few.found, many.found]).toEqual([3, 60]);
    expect(many.n).toBe(few.n);
  });

  it('gives each order its own facts, the same as one order read alone', async () => {
    const [a, b, c] = await backlog(3);
    const tag = (await w.db.insert(schema.tags).values({ name: 'Fragile', color: '#cc0000' }).returning())[0];
    await w.db
      .insert(schema.entityTags)
      .values({ entityType: 'shipment_order', entityId: b as string, tagId: tag.id } as never);
    const orders = await mapSeq(
      [a, b, c],
      async (id) =>
        (
          await w.db
            .select()
            .from(schema.shipmentOrders)
            .where(eq(schema.shipmentOrders.id, id as string))
        )[0],
    );
    const entries = await mapSeq(orders, async (order) => ({
      order,
      lines: await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, order.id)),
    }));
    const together = await ordersFacts(w.db, entries);
    expect(together).toEqual(await mapSeq(orders, async (o) => await orderFacts(w.db, o)));
    expect(together.map((f) => f.orderTag)).toEqual([[], ['Fragile'], []]);
    expect(together.map((f) => f.orderQuantity)).toEqual([1, 1, 1]);
    expect(await ordersFacts(w.db, [])).toEqual([]);
  });
});

describe('takeForWave', () => {
  const cand = (id: number, status: 'Open' | 'Shortage') => ({ id, order: { status } });
  it('takes everything that fits, in the order of the rule', () => {
    const all = [cand(1, 'Shortage'), cand(2, 'Open')];
    expect(takeForWave(all, 2)).toEqual(all);
  });
  it('prefers orders that were not tried yet and keeps the order of the rule', () => {
    const all = [cand(1, 'Shortage'), cand(2, 'Open'), cand(3, 'Shortage'), cand(4, 'Open')];
    expect(takeForWave(all, 3).map((c) => c.id)).toEqual([1, 2, 4]);
  });
});

describe('a backlog larger than one wave', () => {
  it('is worked through tick by tick, each order once, and then the rule waits for its next time', async () => {
    // No stock: every order comes up short, which is the case that would repeat for ever.
    const ids = await backlog(MAX_ORDERS_PER_WAVE + 5);
    const rule = await addRule('Backlog');

    await runDueWaveRules(w.db, NOW);
    expect(await ruleRow(rule.id)).toMatchObject({ runCount: 1, nextRunAt: DUE });
    const [first] = await waves();
    expect(first).toMatchObject({ status: 'Completed', ordersMet: MAX_ORDERS_PER_WAVE });
    expect(summarize(first, 'Picking')).toContain('5 orders left for the next wave');

    const later = new Date(NOW.getTime() + 60_000);
    await runDueWaveRules(w.db, later);
    const after = await ruleRow(rule.id);
    expect(after.runCount).toBe(2);
    expect(Date.parse(after.nextRunAt as string)).toBeGreaterThan(later.getTime());
    const all = await waves();
    expect(all.map((x) => x.ordersMet)).toEqual([MAX_ORDERS_PER_WAVE, 5]);
    expect(all[1].message).toBeNull();
    const tried = await w.db
      .selectDistinct({ id: schema.allocationExceptions.orderId })
      .from(schema.allocationExceptions);
    expect(new Set(tried.map((t) => t.id))).toEqual(new Set(ids));

    expect((await runDueWaveRules(w.db, later)).status).toBe('skipped');
  }, 120_000);

  it('takes one wave when a person runs the rule, and says what is left', async () => {
    await backlog(MAX_ORDERS_PER_WAVE + 1);
    const rule = await addRule('By hand');
    const res = await runWave(w.db, w.ctx, rule.id, { runBy: 'Admin', now: NOW });
    expect(res.summary).toContain('1 order left for the next wave');
    expect(Date.parse((await ruleRow(rule.id)).nextRunAt as string)).toBeGreaterThan(NOW.getTime());
  }, 120_000);

  it('does not count orders no job type takes against the limit, and keeps one row for each', async () => {
    const multi = await addType('Multi only', 'Multi-Item Orders');
    await backlog(MAX_ORDERS_PER_WAVE + 5);
    const rule = await addRule('Nothing fits', DUE, [multi]);
    await runWave(w.db, w.ctx, rule.id, { runBy: 'Admin', now: NOW });
    const res = await runWave(w.db, w.ctx, rule.id, {
      runBy: 'Admin',
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(res.wave).toMatchObject({ ordersMet: MAX_ORDERS_PER_WAVE + 5, shortageOrders: 0 });
    const rows = await w.db.select().from(schema.allocationExceptions);
    expect(rows).toHaveLength(MAX_ORDERS_PER_WAVE + 5);
    expect(rows.every((x) => x.waveNo === res.wave.waveNo)).toBe(true);
  }, 120_000);
});

describe('several due rules', () => {
  it('stops starting rules when the time of the tick is used up, and the rest stay due', async () => {
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 10,
    });
    await backlog(2);
    const late = await addRule('Second', '2026-12-02T14:30:30.000Z');
    const early = await addRule('First', DUE);
    const res = await runDueWaveRules(w.db, NOW, 0);
    expect(res.message).toContain('Due rules waiting for the next tick: 1');
    expect((await ruleRow(early.id)).runCount).toBe(1);
    expect(await ruleRow(late.id)).toMatchObject({ runCount: 0, nextRunAt: '2026-12-02T14:30:30.000Z' });
  });
});
