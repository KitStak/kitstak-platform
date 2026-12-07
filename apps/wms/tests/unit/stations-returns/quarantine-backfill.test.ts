/**
 * F-04 follow-ups: the "Quarantined" damage reason lookup (seed lists, tenant migration for existing
 * warehouses) and the one-time data fix that holds units received as Quarantine before the fix
 * (scripts/quarantine-backfill.ts, through src/server/repositories/quarantine-backfill.ts).
 */
import { and, eq, isNull, like, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { GLOBAL_LOOKUPS } from '@/server/db/seed/lookups';
import { allocateOrders } from '@/server/domain/allocation';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { DEFAULT_INVENTORY_REASONS } from '@/server/repositories/inventory-lookups';
import {
  findUnheldQuarantine,
  holdUnheldQuarantine,
  quarantineSplit,
} from '@/server/repositories/quarantine-backfill';
import type { ScopedCtx } from '@/server/repositories/returns';
import {
  QUARANTINE_DAMAGE_REASON,
  receiveManual,
  receiveManualSchema,
} from '@/server/repositories/returns-receive';
import { migrateTenantSchema, TENANT_MIGRATIONS } from '@/server/tenancy/migrations';
import { createTestDb, type TestDb } from '../../setup/test-db';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const receive = async (
  w: World,
  ctx: ScopedCtx,
  disposition: 'Quarantine' | 'Restock',
  quantity: number,
): Promise<void> => {
  await receiveManual(
    w.db,
    ctx,
    receiveManualSchema.parse({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      stationLocationId: w.loc.returns,
      customerName: 'Walk-in',
      items: [{ productId: w.productId, quantity, disposition }],
    }),
  );
};

/**
 * A Quarantine receive as it was written before the fix: at the station, no damage reason, receipt
 * and ledger notes "Quarantine · <RMA>", line disposition Quarantine. A Restock with no target
 * lands at the station with exactly that shape, so it is received that way and relabelled.
 */
const legacyQuarantine = async (w: World, ctx: ScopedCtx, quantity: number): Promise<void> => {
  await receive(w, ctx, 'Restock', quantity);
  const r = schema.receipts;
  const fresh = await w.db.select().from(r).where(like(r.note, 'Restock · %'));
  for (const receipt of fresh) {
    const note = (receipt.note ?? '').replace(/^Restock · /, 'Quarantine · ');
    await w.db.update(r).set({ note }).where(eq(r.id, receipt.id));
    if (receipt.inventoryTransactionId)
      await w.db
        .update(schema.inventoryTransactions)
        .set({ note })
        .where(eq(schema.inventoryTransactions.id, receipt.inventoryTransactionId));
    if (receipt.returnOrderLineId)
      await w.db
        .update(schema.returnOrderLines)
        .set({ disposition: 'Quarantine' })
        .where(eq(schema.returnOrderLines.id, receipt.returnOrderLineId));
  }
};

const stationBuckets = async (w: World) =>
  await w.db
    .select()
    .from(schema.inventory)
    .where(and(eq(schema.inventory.locationId, w.loc.returns), eq(schema.inventory.productId, w.productId)));

const count = async (w: World, table: string): Promise<number> =>
  Number(
    (
      (await w.db.execute(sql.raw(`SELECT count(*)::int AS n FROM wms.${table}`))) as unknown as {
        rows: { n: number }[];
      }
    ).rows[0]?.n ?? 0,
  );

const writeCounts = async (w: World) => ({
  txns: await count(w, 'inventory_transactions'),
  buckets: await count(w, 'inventory'),
  changes: await count(w, 'change_log'),
  lookups: await count(w, 'lookup_values'),
  onHand: (await stationBuckets(w)).map((b) => [b.onHand, b.allocated, b.damaged, b.damageReason]),
});

describe('"Quarantined" damage reason lookup', () => {
  it('is in the seed and starter seed list and in the defaults added to older databases', () => {
    expect(GLOBAL_LOOKUPS.damage_reason).toContain(QUARANTINE_DAMAGE_REASON);
    expect(DEFAULT_INVENTORY_REASONS).toContainEqual({
      type: 'damage_reason',
      name: QUARANTINE_DAMAGE_REASON,
    });
  });

  describe('tenant migration for existing warehouses', () => {
    let t: TestDb;
    beforeEach(async () => {
      t = await createTestDb();
    });
    afterEach(() => t.close());

    const migration = TENANT_MIGRATIONS.find((m) => m.name === '0003_damage_reason_quarantined');
    const run = async () => {
      // The template already recorded it; forget that so the statement runs again.
      await t.pg.exec(`DELETE FROM wms.__tenant_migrations WHERE name = '0003_damage_reason_quarantined'`);
      return await migrateTenantSchema(t.db, 'wms', migration ? [migration] : []);
    };
    const quarantined = async () =>
      await t.db
        .select()
        .from(schema.lookupValues)
        .where(
          and(
            eq(schema.lookupValues.type, 'damage_reason'),
            eq(schema.lookupValues.name, QUARANTINE_DAMAGE_REASON),
            isNull(schema.lookupValues.clientId),
            isNull(schema.lookupValues.warehouseId),
          ),
        );

    it('adds it once, after the existing damage reasons, to a warehouse that has lookups', async () => {
      expect(migration).toBeDefined();
      await t.db.insert(schema.lookupValues).values({ type: 'damage_reason', name: 'Damaged', sortOrder: 4 });
      expect((await run()).applied).toEqual(['0003_damage_reason_quarantined']);
      await run();
      const rows = await quarantined();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ sortOrder: 5, isActive: true, version: 1 });
      expect(rows[0]?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('keeps an existing (deactivated) value as it is', async () => {
      await t.db
        .insert(schema.lookupValues)
        .values({ type: 'damage_reason', name: QUARANTINE_DAMAGE_REASON, isActive: false });
      await run();
      const rows = await quarantined();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.isActive).toBe(false);
    });

    it('adds nothing to an empty schema (the seed adds it there)', async () => {
      await run();
      expect(await quarantined()).toEqual([]);
    });
  });
});

describe('quarantineSplit', () => {
  it('caps by what the bucket holds and splits free from allocated units', () => {
    expect(quarantineSplit({ onHand: 3, allocated: 1, received: 3, alreadyHeld: 0 })).toEqual({
      quarantined: 3,
      toHold: 2,
      needsReview: 1,
    });
    expect(quarantineSplit({ onHand: 5, allocated: 0, received: 2, alreadyHeld: 0 })).toEqual({
      quarantined: 2,
      toHold: 2,
      needsReview: 0,
    });
    expect(quarantineSplit({ onHand: 1, allocated: 0, received: 3, alreadyHeld: 0 }).quarantined).toBe(1);
    expect(quarantineSplit({ onHand: 4, allocated: 0, received: 2, alreadyHeld: 2 }).quarantined).toBe(0);
  });
});

describe('quarantine backfill (data fix)', () => {
  let w: World;
  let ctx: ScopedCtx;
  beforeEach(async () => {
    w = await createWorld();
    ctx = { ...w.ctx, scope: { warehouseIds: [w.warehouseId], clientIds: 'all' } } as ScopedCtx;
  });
  afterEach(() => w.close());

  it('dry run lists RMA, SKU, lot, location, on hand and allocated, and writes nothing', async () => {
    await legacyQuarantine(w, ctx, 2);
    const before = await writeCounts(w);
    const rows = await findUnheldQuarantine(w.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      warehouse: 'MLT1',
      sku: 'MLT-WIDGET-01',
      lotNumber: null,
      onHand: 2,
      allocated: 0,
      quarantined: 2,
      toHold: 2,
      needsReview: 0,
    });
    expect(rows[0]?.rmas).toMatch(/\S/);
    expect(rows[0]?.location).toBeTruthy();
    expect(await writeCounts(w)).toEqual(before);
  });

  it('apply holds only the unallocated units, leaves the allocation alone and flags it for review', async () => {
    await legacyQuarantine(w, ctx, 3);
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    expect(
      (await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId })).allocated,
    ).toEqual([o.id]);

    const res = await holdUnheldQuarantine(w.db);
    expect(res.failed).toEqual([]);
    expect(res.reasonAdded).toBe(true);
    expect(res.held.map((h) => h.units)).toEqual([2]);
    expect(res.review.map((r) => r.needsReview)).toEqual([1]);

    const buckets = await stationBuckets(w);
    const held = buckets.find((b) => b.damageReason === QUARANTINE_DAMAGE_REASON);
    const sellable = buckets.find((b) => b.damageReason === null);
    expect(held).toMatchObject({ onHand: 2, allocated: 0, damaged: 2 });
    expect(sellable).toMatchObject({ onHand: 1, allocated: 1, damaged: 0 });
    const lines = await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id));
    expect(lines.reduce((s, l) => s + l.allocatedQuantity, 0)).toBe(1);

    const txns = await w.db
      .select()
      .from(schema.inventoryTransactions)
      .where(eq(schema.inventoryTransactions.type, 'Attributes Change'));
    expect(txns).toHaveLength(1);
    expect(txns[0]).toMatchObject({
      uomQty: 2,
      fromDamageReason: null,
      toDamageReason: QUARANTINE_DAMAGE_REASON,
      source: 'Quarantine data fix',
    });
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('a second apply changes nothing', async () => {
    await legacyQuarantine(w, ctx, 3);
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
    await holdUnheldQuarantine(w.db);
    const before = await writeCounts(w);

    const again = await holdUnheldQuarantine(w.db);
    expect(again.held).toEqual([]);
    expect(again.failed).toEqual([]);
    expect(again.reasonAdded).toBe(false);
    // The allocated unit is still reported for review, and nothing is holdable.
    expect(again.found.map((r) => [r.toHold, r.needsReview])).toEqual([[0, 1]]);
    expect(await writeCounts(w)).toEqual(before);
  });

  it('holds only the quarantined units of a bucket shared with restocked units, once', async () => {
    await receive(w, ctx, 'Restock', 2);
    await w.db
      .update(schema.receipts)
      .set({ note: 'Restocked earlier' })
      .where(like(schema.receipts.note, 'Restock · %'));
    await legacyQuarantine(w, ctx, 1);
    expect((await stationBuckets(w)).map((b) => b.onHand)).toEqual([3]);

    const res = await holdUnheldQuarantine(w.db);
    expect(res.held.map((h) => h.units)).toEqual([1]);
    const buckets = await stationBuckets(w);
    expect(buckets.find((b) => b.damageReason === null)?.onHand).toBe(2);
    expect(buckets.find((b) => b.damageReason === QUARANTINE_DAMAGE_REASON)?.onHand).toBe(1);
    expect((await holdUnheldQuarantine(w.db)).held).toEqual([]);
    expect(await findUnheldQuarantine(w.db)).toEqual([]);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });

  it('ignores Quarantine receives made after the fix and Restock receives', async () => {
    await receive(w, ctx, 'Quarantine', 1);
    await receive(w, ctx, 'Restock', 1);
    expect(await findUnheldQuarantine(w.db)).toEqual([]);
    expect((await holdUnheldQuarantine(w.db)).held).toEqual([]);
  });
});
