/**
 * F-26: Create RMA had no custom RMA code (codes went in the Note), only six return reasons, no
 * restock flag, and restocked units landed as Each while the pick faces held Case.
 *  - a typed RMA code is saved, unique per client in any letter case; blank uses the sequence and
 *    skips a code the client already typed;
 *  - the restock flag is stored and makes the Return Station start items as Restock or Quarantine;
 *  - restocked units join the pack type the product's pick faces hold;
 *  - more return reasons are seeded, and existing warehouses get them once.
 */
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCreatePayload, rmaCodeError, type RmaFormValues } from '@/components/returns/rma-form';
import { EMPTY_LABEL } from '@/components/returns/return-label-fields-model';
import { itemsFromRma } from '@/components/returns/return-station-model';
import * as schema from '@/server/db/schema';
import { GLOBAL_LOOKUPS } from '@/server/db/seed/lookups';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { sequences } from '@/server/domain';
import { shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { createRmaSchema, getReturnDetail, insertRma, type ScopedCtx } from '@/server/repositories/returns';
import { receiveRma, receiveRmaSchema } from '@/server/repositories/returns-receive';
import { renderTenantMigration, TENANT_MIGRATIONS } from '@/server/tenancy/migrations';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let ctx: ScopedCtx;
beforeEach(async () => {
  w = await createWorld();
  ctx = { ...w.ctx, scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } } as ScopedCtx;
  await w.db
    .insert(schema.productPackTypes)
    .values([{ productId: w.productId, packType: 'Case', kind: 'Hierarchical', uomQty: 12 }]);
});
afterEach(() => w.close());

/** Ships `qty` units of the widget from a stock bucket of `packType` (pick, pack, ship). */
async function shipped(qty: number, packType = 'Each'): Promise<{ orderId: string; lineId: string }> {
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

const rma = (orderId: string, lineId: string, extra: Record<string, unknown> = {}) =>
  createRmaSchema.parse({
    shipmentOrderId: orderId,
    lines: [{ orderLineId: lineId, quantity: 1 }],
    ...extra,
  });

describe('F-26 custom RMA code', () => {
  it('saves a typed code and refuses the same code for the same client in any letter case', async () => {
    const { orderId, lineId } = await shipped(3);
    const a = await insertRma(w.db, ctx, rma(orderId, lineId, { rmaCode: ' R-1001 ' }));
    expect(a.rmaCode).toBe('R-1001');
    await expect(insertRma(w.db, ctx, rma(orderId, lineId, { rmaCode: 'r-1001' }))).rejects.toThrow(
      /RMA code r-1001 is already used/,
    );
  });

  it('lets another client use the same code', async () => {
    await w.db.insert(schema.returnOrders).values({
      rmaCode: 'R-2000',
      warehouseId: w.warehouseId,
      clientId: w.otherClientId,
      source: 'Manual',
    });
    const { orderId, lineId } = await shipped(2);
    expect((await insertRma(w.db, ctx, rma(orderId, lineId, { rmaCode: 'R-2000' }))).rmaCode).toBe('R-2000');
  });

  it('a blank code takes the next sequence code the client has not used', async () => {
    const { orderId, lineId } = await shipped(3);
    const upcoming = await sequences.peek(w.db, 'rma');
    await insertRma(w.db, ctx, rma(orderId, lineId, { rmaCode: upcoming }));
    const auto = await insertRma(w.db, ctx, rma(orderId, lineId, { rmaCode: '' }));
    expect(auto.rmaCode).not.toBe(upcoming);
    expect(auto.rmaCode).toMatch(/^RMA\d{6}$/);
  });

  it('only accepts scannable codes', () => {
    expect(
      createRmaSchema.safeParse({
        shipmentOrderId: 'x',
        lines: [{ orderLineId: 'y', quantity: 1 }],
        rmaCode: 'R 1',
      }).success,
    ).toBe(false);
    expect(rmaCodeError('R 1')).toMatch(/no spaces/);
    expect(rmaCodeError('LOOP-55/A#2')).toBeNull();
    expect(rmaCodeError('')).toBeNull();
  });
});

describe('F-26 restock flag', () => {
  it('is stored, shown on the RMA, and sets where the Return Station starts each item', async () => {
    const { orderId, lineId } = await shipped(2);
    const held = await insertRma(w.db, ctx, rma(orderId, lineId, { restock: false }));
    const kept = await insertRma(w.db, ctx, rma(orderId, lineId));
    const heldDetail = await getReturnDetail(w.db, ctx.scope, held.id);
    const keptDetail = await getReturnDetail(w.db, ctx.scope, kept.id);
    expect(heldDetail.restock).toBe(false);
    expect(keptDetail.restock).toBe(true);
    expect(itemsFromRma(heldDetail.lines, { restock: heldDetail.restock })[0]?.disposition).toBe(
      'Quarantine',
    );
    expect(itemsFromRma(keptDetail.lines, { restock: keptDetail.restock })[0]?.disposition).toBe('Restock');
  });

  it('is sent by the Create RMA form with the typed code', () => {
    const values: RmaFormValues = {
      orderId: 'o1',
      rmaCode: '  LOOP-77 ',
      restock: false,
      lines: [{ orderLineId: 'ol1', selected: true, quantity: 1, reasonId: null }],
      expectedReturnDate: null,
      note: '',
      createLabel: false,
      label: EMPTY_LABEL,
      returnAddressId: null,
      returnInfo: { carrierCode: null, carrierServiceName: '', shippingCost: null, trackingNumbers: [] },
    };
    expect(buildCreatePayload(values)).toMatchObject({ rmaCode: 'LOOP-77', restock: false });
    expect(buildCreatePayload({ ...values, rmaCode: '', restock: true })).toMatchObject({
      rmaCode: null,
      restock: true,
    });
  });
});

describe('F-26 restock pack type', () => {
  it('restocked eaches join the Case pack the pick face holds', async () => {
    const { orderId, lineId } = await shipped(12, 'Case');
    // The pick face (area Picking) holds the product as Case.
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageB,
      qty: 24,
      packType: 'Case',
    });
    const created = await insertRma(w.db, ctx, {
      shipmentOrderId: orderId,
      lines: [{ orderLineId: lineId, quantity: 12 }],
    });
    await receiveRma(
      w.db,
      ctx,
      receiveRmaSchema.parse({
        returnOrderId: created.id,
        stationLocationId: w.loc.returns,
        items: [{ productId: w.productId, quantity: 12, disposition: 'Restock' }],
      }),
    );
    const [receipt] = await w.db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.returnOrderId, created.id));
    // What was received is kept on the receipt (12 Each)...
    expect(receipt).toMatchObject({ packType: 'Each', quantity: 12, uomQuantity: 12 });
    // ...and the units are stored under the pick face pack type, not as a stray Each bucket.
    const stock = await w.db
      .select()
      .from(schema.inventory)
      .where(
        and(eq(schema.inventory.locationId, w.loc.returns), eq(schema.inventory.productId, w.productId)),
      );
    expect(stock.map((s) => [s.packType, s.onHand])).toEqual([['Case', 12]]);
  });

  it('keeps the received pack when no pick face is known, and Quarantine is never relabelled', async () => {
    const { orderId, lineId } = await shipped(2);
    const created = await insertRma(w.db, ctx, {
      shipmentOrderId: orderId,
      lines: [{ orderLineId: lineId, quantity: 2 }],
    });
    await receiveRma(
      w.db,
      ctx,
      receiveRmaSchema.parse({
        returnOrderId: created.id,
        stationLocationId: w.loc.returns,
        items: [
          { productId: w.productId, quantity: 1, disposition: 'Restock' },
          { productId: w.productId, quantity: 1, disposition: 'Quarantine' },
        ],
      }),
    );
    const stock = await w.db
      .select()
      .from(schema.inventory)
      .where(
        and(eq(schema.inventory.locationId, w.loc.returns), eq(schema.inventory.productId, w.productId)),
      );
    expect(stock.every((s) => s.packType === 'Each')).toBe(true);
  });
});

describe('F-26 return reasons', () => {
  it('seeds fourteen reasons for new warehouses', () => {
    expect(GLOBAL_LOOKUPS.return_reason).toHaveLength(14);
    expect(GLOBAL_LOOKUPS.return_reason).toEqual(
      expect.arrayContaining(['Wrong item sent', 'Duplicate order']),
    );
  });

  it('migration 0021 adds the new reasons once to a seeded warehouse and keeps its own', async () => {
    const migration = TENANT_MIGRATIONS.find((m) => m.name === '0021_more_return_reasons');
    expect(migration).toBeDefined();
    const run = async () => {
      for (const statement of renderTenantMigration(migration!, 'wms'))
        await w.db.execute(sql.raw(statement));
    };
    const names = async () =>
      (
        await w.db
          .select({ name: schema.lookupValues.name })
          .from(schema.lookupValues)
          .where(eq(schema.lookupValues.type, 'return_reason'))
      ).map((r) => r.name);
    // An empty schema (before its seed) gets nothing here.
    await run();
    expect(await names()).toEqual([]);
    await w.db.insert(schema.lookupValues).values([
      { type: 'return_reason', name: 'Wrong size', sortOrder: 0 },
      { type: 'return_reason', name: 'wrong item sent', sortOrder: 1 },
    ]);
    await run();
    await run();
    const after = await names();
    expect(after).toHaveLength(9);
    expect(after.filter((n) => n.toLowerCase() === 'wrong item sent')).toEqual(['wrong item sent']);
    expect(after).toEqual(expect.arrayContaining(['Refused or undeliverable', 'Arrived too late']));
  });
});
