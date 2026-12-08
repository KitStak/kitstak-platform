/**
 * F-03: a return of eaches against an order that shipped as a case failed the Return Process
 * "Pack type match" rule, and the only way out was switching the rule off for every client.
 *  - eaches (any smaller pack of the same SKU) of a shipped case are accepted, counted in units;
 *  - more units than shipped, or a SKU that never shipped, is still refused;
 *  - a genuine mismatch can be received anyway with a reason, recorded on the receipt and change log,
 *    only for callers allowed to (receive returns or change the return settings).
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkReturnLine,
  DEFAULT_RETURN_RULES,
  fitsShippedPack,
  returnRulesSchema,
  toggleReturnRule,
} from '@/lib/grid-defs/admin/return-rules';
import {
  itemsFromRma,
  itemsPayload,
  validateItems,
  withPackMismatches,
} from '@/components/returns/return-station-model';
import type { AuthContext } from '@/server/auth/context';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { canOverridePackType, insertRma, type ScopedCtx } from '@/server/repositories/returns';
import {
  receiveManual,
  receiveManualSchema,
  receiveRma,
  receiveRmaSchema,
  returnRuleErrors,
  type RuleItem,
} from '@/server/repositories/returns-receive';
import { shippedAttributes } from '@/server/repositories/returns-shipped';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let ctx: ScopedCtx;
beforeEach(async () => {
  w = await createWorld();
  ctx = { ...w.ctx, scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } } as ScopedCtx;
  await w.db.insert(schema.productPackTypes).values([
    { productId: w.productId, packType: 'Case', kind: 'Hierarchical', uomQty: 12 },
    { productId: w.productId, packType: 'Inner', kind: 'Hierarchical', uomQty: 6 },
  ]);
});
afterEach(() => w.close());

/** Ships `qty` units of the widget from a stock bucket of `packType` (pick, pack, ship). */
async function shipped(qty: number, packType: string): Promise<{ orderId: string; lineId: string }> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty,
    packType,
  });
  const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: qty }]));
  await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
  for (const [type, loc] of [
    ['Picking', w.loc.pick],
    ['Packing', w.loc.pack],
  ] as const) {
    const ids = (
      await w.db
        .select()
        .from(schema.tasks)
        .where(and(eq(schema.tasks.jobId, jobId ?? ''), eq(schema.tasks.taskType, type)))
    ).map((t) => t.id);
    if (ids.length) await execute(w.db, w.ctx, { taskIds: ids, targetLocationId: loc });
  }
  expect((await shipOrders(w.db, w.ctx, { orderIds: [o.id], requireLabel: false })).failed).toEqual([]);
  const line = (
    await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id)).limit(1)
  )[0];
  return { orderId: o.id, lineId: line?.id ?? '' };
}

const rules = async (orderId: string, items: readonly RuleItem[], canOverride = false) =>
  await returnRuleErrors(w.db, { id: orderId, warehouseId: w.warehouseId }, w.warehouseId, items, {
    canOverride,
  });

describe('F-03 eaches of a case-shipped order', () => {
  it('receives 12 Each against an order that shipped one Case of 12', async () => {
    const { orderId, lineId } = await shipped(12, 'Case');
    expect((await shippedAttributes(w.db, orderId)).get(w.productId)?.packTypes).toEqual(['Case']);
    const rma = await insertRma(w.db, ctx, {
      shipmentOrderId: orderId,
      lines: [{ orderLineId: lineId, quantity: 12 }],
    });
    const [line] = await w.db
      .select()
      .from(schema.returnOrderLines)
      .where(eq(schema.returnOrderLines.returnOrderId, rma.id));
    expect(line?.packType).toBe('Each');
    const res = await receiveRma(
      w.db,
      ctx,
      receiveRmaSchema.parse({
        returnOrderId: rma.id,
        stationLocationId: w.loc.returns,
        items: [{ productId: w.productId, quantity: 12, disposition: 'Restock' }],
      }),
    );
    expect(res).toMatchObject({ status: 'Completed', receivedQty: 12 });
  });

  it('counts units across pack types and still refuses more units than shipped', async () => {
    const { orderId } = await shipped(12, 'Case');
    expect(await rules(orderId, [{ productId: w.productId, quantity: 2, packType: 'Inner' }])).toEqual({});
    expect(await rules(orderId, [{ productId: w.productId, quantity: 1, packType: 'Case' }])).toEqual({});
    const over = await rules(orderId, [
      { productId: w.productId, quantity: 1, packType: 'Case' },
      { productId: w.productId, quantity: 1, packType: 'Each' },
    ]);
    expect(over['items.1.quantity']?.[0]).toMatch(/Only 0 more can be returned \(shipped 12\)/);
    const tooMany = await rules(orderId, [{ productId: w.productId, quantity: 13, packType: 'Each' }]);
    expect(tooMany['items.0.quantity']?.[0]).toMatch(/Only 12 more can be returned/);
  });

  it('still refuses a SKU that never shipped on the order', async () => {
    const { orderId } = await shipped(12, 'Case');
    const errs = await rules(orderId, [{ productId: w.product2Id, quantity: 1, packType: 'Each' }], true);
    expect(errs['items.0.productId']?.[0]).toMatch(/This SKU was not shipped on the order/);
  });

  it('a bigger pack than shipped, or an unknown pack type, is still a mismatch', async () => {
    const { orderId } = await shipped(12, 'Each');
    const big = await rules(orderId, [{ productId: w.productId, quantity: 1, packType: 'Case' }]);
    expect(big['items.0.packType']?.[0]).toMatch(/Pack type Case was not shipped on the order/);
    const unknown = await rules(orderId, [{ productId: w.productId, quantity: 1, packType: 'Pallet' }]);
    expect(unknown['items.0.packType']?.[0]).toMatch(/Pack type Pallet was not shipped/);
  });
});

describe('F-03 receive anyway with a reason', () => {
  it('waives only the pack type match, records the reason, and needs permission', async () => {
    const { orderId } = await shipped(12, 'Each');
    const item = {
      productId: w.productId,
      quantity: 1,
      disposition: 'Restock',
      packType: 'Case',
      packTypeOverrideReason: 'Customer sent back a sealed case',
    };
    const body = () =>
      receiveManualSchema.parse({
        warehouseId: w.warehouseId,
        clientId: w.clientId,
        shipmentOrderId: orderId,
        stationLocationId: w.loc.returns,
        items: [item],
      });
    // Without the permission the reason is not enough.
    await expect(async () => await receiveManual(w.db, ctx, body())).rejects.toThrow(
      /permission to receive returns to receive anyway/,
    );
    // More units than shipped is never waived.
    const over = await rules(orderId, [{ ...item, quantity: 2 }], true);
    expect(over['items.0.quantity']?.[0]).toMatch(/Only 12 more can be returned/);
    expect(over['items.0.packType']).toBeUndefined();

    const res = await receiveManual(w.db, ctx, body(), { canOverridePackType: true });
    expect(res.status).toBe('Completed');
    const [receipt] = await w.db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.returnOrderId, res.returnOrderId));
    expect(receipt).toMatchObject({ packType: 'Case', uomQuantity: 12 });
    expect(receipt?.lineNote).toBe(
      'Received anyway: Pack type Case was not shipped on the order. Reason: Customer sent back a sealed case',
    );
    const log = await w.db
      .select()
      .from(schema.changeLog)
      .where(
        and(
          eq(schema.changeLog.parentEntityId, res.returnOrderId),
          eq(schema.changeLog.field, 'packTypeMatchOverride'),
        ),
      );
    expect(log.map((l) => l.toValue)).toEqual([receipt?.lineNote]);
  });

  it('only callers who can receive returns or change return settings may override', () => {
    const auth = (keys: string[]) => ({ permissions: new Set(keys) }) as unknown as AuthContext;
    expect(canOverridePackType(auth(['inventory.return_station.receive_return']))).toBe(true);
    expect(canOverridePackType(auth(['settings.data_setup.view']))).toBe(true);
    expect(canOverridePackType(auth(['inventory.return_station.view']))).toBe(false);
  });
});

describe('F-03 station "Receive anyway" model', () => {
  const [row] = itemsFromRma([
    {
      id: 'l1',
      productId: 'p1',
      sku: 'SKU-1',
      name: 'Widget',
      imageUrl: null,
      requestedQty: 12,
      returnedQty: 0,
    },
  ]);
  const item = { ...row!, quantity: 12 };
  const mismatch = 'Pack type Each was not shipped on the order (Return Process: Pack type match)';

  it('keeps the server mismatch on the row, needs a reason, then sends it', () => {
    const [kept] = withPackMismatches([item], { l1: { packType: mismatch } });
    expect(kept?.packOverride).toEqual({ message: mismatch, on: false, reason: '' });
    // Not ticked: nothing extra is sent.
    expect(itemsPayload([kept!], true)[0]).not.toHaveProperty('packTypeOverrideReason');
    const ticked = { ...kept!, packOverride: { message: mismatch, on: true, reason: ' ' } };
    expect(validateItems([ticked], DEFAULT_RETURN_RULES).errors.l1?.packType).toBe(
      'Enter a reason to receive anyway',
    );
    const reasoned = { ...ticked, packOverride: { ...ticked.packOverride, reason: ' Opened case ' } };
    expect(validateItems([reasoned], DEFAULT_RETURN_RULES).message).toBeNull();
    expect(itemsPayload([reasoned], true)[0]).toMatchObject({ packTypeOverrideReason: 'Opened case' });
    // A row already carrying a choice is left alone on the next refusal.
    expect(withPackMismatches([reasoned], { l1: { packType: 'other' } })[0]).toBe(reasoned);
  });
});

describe('F-03 Return Process switches save on change', () => {
  it('builds the full rule set with the read version and a toast', () => {
    const t = toggleReturnRule(DEFAULT_RETURN_RULES, 7, 'packTypeMatch', false);
    expect(t.rules.packTypeMatch).toBe(false);
    expect(t.rules.lotNumberMatch).toBe(true);
    expect(t.body).toEqual({ ...DEFAULT_RETURN_RULES, packTypeMatch: false, version: 7 });
    expect(returnRulesSchema.safeParse(t.body).success).toBe(true);
    expect(t.toast).toBe('Pack type match turned off');
    expect(toggleReturnRule(t.rules, 8, 'packTypeMatch', true).toast).toBe('Pack type match turned on');
  });
});

describe('F-03 pure pack check', () => {
  const units = new Map([
    ['each', 1],
    ['inner', 6],
    ['case', 12],
  ]);
  it('accepts a smaller known pack of a shipped one and counts units', () => {
    expect(fitsShippedPack('Each', [{ packTypeId: 'Case' }], units)).toBe(true);
    expect(fitsShippedPack('Inner', [{ packTypeId: 'Case' }], units)).toBe(true);
    expect(fitsShippedPack('Case', [{ packTypeId: 'Inner' }], units)).toBe(false);
    expect(fitsShippedPack('Each', [{ packTypeId: 'Case' }], undefined)).toBe(false);
    const shipped = [{ productId: 'p', qty: 12, packTypeId: 'Case' }];
    expect(
      checkReturnLine(
        DEFAULT_RETURN_RULES,
        shipped,
        { productId: 'p', qty: 12, packTypeId: 'Each' },
        { packUnits: units },
      ),
    ).toEqual([]);
    expect(
      checkReturnLine(
        DEFAULT_RETURN_RULES,
        shipped,
        { productId: 'p', qty: 3, packTypeId: 'Inner', unitsPerPack: 6 },
        { packUnits: units },
      ).map((v) => v.rule),
    ).toEqual(['preventExceedingShippedQty']);
  });
});
