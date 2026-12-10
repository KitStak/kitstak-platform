/** Settings › Auto code generation "Keep adding manually": forms get no suggested code and typed codes never move the sequence. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { sequences } from '@/server/domain';
import { nextCountCode } from '@/server/repositories/counts-plans';
import { createOrder, createOrderBodySchema } from '@/server/repositories/orders-commands';
import { nextPurchaseOrderCode } from '@/server/repositories/purchase-orders-commands';
import { resolveRmaCode } from '@/server/repositories/returns';
import { nextPlanCode } from '@/server/repositories/shipment-plans';
import { nextWorkOrderCode } from '@/server/repositories/work-orders';
import { createWorld, orderInput, type World } from './fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

const keepManual = async (key: string, nextValue = 1) =>
  await w.db
    .insert(schema.codeSequences)
    .values({ key, warehouseId: '*', prefix: key.toUpperCase(), padding: 6, nextValue, autoGenerate: false });

const nextValueOf = async (key: string) =>
  (await w.db.select().from(schema.codeSequences)).find((r) => r.key === key)?.nextValue;

describe('manual code sequences', () => {
  it('suggests nothing for any sequence kept manual', async () => {
    for (const key of ['so', 'po', 'workOrder', 'rma', 'shipmentPlan', 'count']) await keepManual(key);
    expect(await nextPurchaseOrderCode(w.db)).toBeNull();
    expect(await nextWorkOrderCode(w.db)).toBeNull();
    expect(await nextCountCode(w.db)).toBeNull();
    expect(await nextPlanCode(w.db)).toBeNull();
    expect(await sequences.suggest(w.db, 'rma')).toBeNull();
    expect(await sequences.suggest(w.db, 'so')).toBeNull();
  });

  it('still suggests when the sequence generates codes', async () => {
    expect(await nextWorkOrderCode(w.db)).toMatch(/^WO\d{6}$/);
    expect(await nextPlanCode(w.db)).toMatch(/^SP\d{6}$/);
  });

  it('a typed code that matches the counter does not move a manual sequence', async () => {
    await keepManual('shipmentPlan', 7);
    await sequences.consumeIfSuggested(w.db, 'shipmentPlan', 'SHIPMENTPLAN000007');
    expect(await nextValueOf('shipmentPlan')).toBe(7);
  });

  it('a saved suggestion is used up when the sequence generates codes', async () => {
    const code = (await nextPlanCode(w.db)) as string;
    await sequences.consumeIfSuggested(w.db, 'shipmentPlan', code);
    expect(await nextPlanCode(w.db)).not.toBe(code);
  });

  it('keeps the typed SO code even when the client marks it auto', async () => {
    await keepManual('so');
    const order = await createOrder(
      w.db,
      w.ctx,
      createOrderBodySchema.parse({
        ...orderInput(w, [{ productId: w.productId, quantity: 1 }]),
        code: 'MY-ORDER-1',
        autoCode: true,
      }),
    );
    expect(order.code).toBe('MY-ORDER-1');
  });

  it('a typed SO code equal to the counter does not move a manual sequence', async () => {
    await keepManual('so', 5);
    const typed = await sequences.peek(w.db, 'so');
    const order = await createOrder(
      w.db,
      w.ctx,
      createOrderBodySchema.parse({
        ...orderInput(w, [{ productId: w.productId, quantity: 1 }]),
        code: typed,
      }),
    );
    expect(order.code).toBe(typed);
    expect(await nextValueOf('so')).toBe(5);
  });
});

describe('RMA codes', () => {
  it('kept manual: a person must type a unique code; imports still get the next one', async () => {
    await keepManual('rma');
    await expect(resolveRmaCode(w.db, w.clientId, null)).rejects.toMatchObject({
      fieldErrors: { rmaCode: ['Enter an RMA code'] },
    });
    expect(await resolveRmaCode(w.db, w.clientId, '  RET-1 ')).toBe('RET-1');
    expect(await resolveRmaCode(w.db, w.clientId, null, { system: true })).toBe('RMA000001');
  });

  it('auto: no code takes the next one; a typed code that is already used is refused', async () => {
    const first = await resolveRmaCode(w.db, w.clientId, null);
    expect(first).toMatch(/^RMA\d{6}$/);
    await w.db.insert(schema.returnOrders).values({
      rmaCode: 'RET-9',
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      status: 'Pending',
    } as typeof schema.returnOrders.$inferInsert);
    await expect(resolveRmaCode(w.db, w.clientId, 'ret-9')).rejects.toMatchObject({
      fieldErrors: {
        rmaCode: ['ret-9 is already used for this client. Enter another code or leave it blank.'],
      },
    });
  });
});
