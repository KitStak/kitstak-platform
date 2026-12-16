import { createOrder } from '@/server/domain/orders';
import { getAtp } from '@/server/domain/atp';
import { getCallLog, listCallLogs } from '@/server/repositories/carriers';
import { scopeSql } from '@/server/repositories/shipping-grid';
import { eq, sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import type { ClientScope } from '@/server/auth/scope';
import {
  carrierCallLogs,
  inventory,
  products,
  kitComponents,
  shipmentOrders,
  purchaseOrders,
  purchaseOrderLines,
} from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { listAtp } from '@/server/repositories/inventory-atp';
import { findBucketRow, listBuckets } from '@/server/repositories/inventory-by-location';
import { atpExport, byLocationExport, totalInventoryExport } from '@/server/repositories/inventory-export';
import { listTotalInventory } from '@/server/repositories/inventory-total';
import { createWorld, orderInput } from '../foundation/domain/fixtures';

it('applies customer restrictions before listing, totaling and exporting inventory', async () => {
  const w = await createWorld();
  try {
    const { db, warehouseId, clientId, productId } = w;
    const add = async (qty: number, locationId: string) =>
      (await ledger.add(db, w.ctx, { warehouseId, clientId, productId, locationId, qty })).bucket.id;
    const mine = await add(2, w.loc.storageA);
    const other = await add(10, w.loc.storageB);
    const missing = await add(100, w.loc.pick);
    // Model legacy stock with missing or inconsistent ownership. The product alone cannot grant access.
    await db.update(inventory).set({ clientId: null }).where(eq(inventory.id, missing));
    await db.update(inventory).set({ clientId: w.otherClientId }).where(eq(inventory.id, other));
    const query = EMPTY_GRID_QUERY;
    async function check(clientIds: ClientScope, ids: string[], qty: number) {
      const scope = { warehouseIds: [warehouseId], clientIds };
      const auth = {
        scope,
        viewScope: scope,
        context: { warehouseId: null, clientId: null },
      } as unknown as AuthContext;
      const ctx = { db, auth, query, gridKey: 'inventory', rawQuery: '' };
      const rows = await listBuckets(db, auth, query);
      expect(rows.rows.map((r) => r.id).sort()).toEqual([...ids].sort());
      expect(rows.total).toBe(ids.length);
      expect((await byLocationExport.fetchPage(ctx, 1, 50)).rows.map((r) => r.id).sort()).toEqual(
        [...ids].sort(),
      );
      for (const id of [mine, other, missing])
        expect((await findBucketRow(db, auth, id))?.id).toBe(ids.includes(id) ? id : undefined);
      for (const result of [
        await listTotalInventory(db, auth, query),
        await listAtp(db, auth, query),
        await totalInventoryExport.fetchPage(ctx, 1, 50),
        await atpExport.fetchPage(ctx, 1, 50),
      ]) {
        expect(result.rows.filter((r) => r.productId === productId).map((r) => Number(r.totalQty))).toEqual(
          qty ? [qty] : [],
        );
      }
    }
    await check('all', [mine, other, missing], 112);
    await check([clientId], [mine], 2);
    await check([], [], 0);
    // The 100 units with NULL ownership and the 10 belonging to another client
    // cannot contribute to the assigned SKU's availability.
    const assigned = { clientIds: [clientId], productIds: [productId] };
    expect(await getAtp(db, assigned)).toMatchObject([{ onHand: 2, currentAtp: 2 }]);
    await db.update(inventory).set({ clientId: null }).where(eq(inventory.id, mine));
    // No visible supply or demand remains, so ATP omits the SKU entirely.
    expect(await getAtp(db, assigned)).toEqual([]);
    const scope = { warehouseIds: [warehouseId], clientIds: [clientId] };
    const auth = {
      scope,
      viewScope: scope,
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    const totals = await listTotalInventory(db, auth, query);
    expect(Number(totals.rows.find((r) => r.productId === productId)?.totalQty)).toBe(0);
  } finally {
    await w.close();
  }
}, 60000);

it('uses the same customer rule in carrier transactions and shipment plan lists', async () => {
  const w = await createWorld();
  try {
    const { db, warehouseId, clientId, otherClientId } = w;
    const rows = await db
      .insert(carrierCallLogs)
      .values(
        [clientId, otherClientId, null].map((clientId) => ({
          warehouseId,
          clientId,
          connectionId: w.carrierConnectionId,
          step: 'LabelGeneration' as const,
          status: 'Error' as const,
          httpCode: 400,
          responseMs: 2,
          requestJson: '{}',
          responseJson: '{}',
        })),
      )
      .returning();
    for (const [clientIds, count] of [
      ['all', 3],
      [[clientId], 1],
      [[], 0],
    ] as const) {
      const scope = { warehouseIds: [warehouseId], clientIds };
      const auth = { scope, viewScope: scope } as unknown as AuthContext;
      const result = await listCallLogs(db, auth, 'LabelGeneration', EMPTY_GRID_QUERY);
      expect(result.total).toBe(count);
      const selected = await db
        .select()
        .from(carrierCallLogs)
        .where(scopeSql(sql`${carrierCallLogs.warehouseId}`, sql`${carrierCallLogs.clientId}`, scope));
      expect(selected.map((r) => r.id).sort()).toEqual(
        rows
          .slice(0, count)
          .map((r) => r.id)
          .sort(),
      );
      for (const [i, row] of rows.entries()) {
        const detail = getCallLog(db, auth, row.id);
        if (i < count) await expect(detail).resolves.toMatchObject({ id: row.id });
        else await expect(detail).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
    }
  } finally {
    await w.close();
  }
}, 60000);

it('filters sales and purchase orders before computing component and kit demand', async () => {
  const w = await createWorld();
  try {
    const { db, warehouseId, productId, product2Id: kitId, clientId, otherClientId } = w;
    // Keep products fixed while changing order ownership to model mismatched historical rows.
    for (const [customer, multiple] of [
      [clientId, 1],
      [otherClientId, 10],
    ] as const) {
      const order = await createOrder(
        db,
        w.ctx,
        orderInput(w, [
          { productId, quantity: multiple },
          { productId: kitId, quantity: 2 * multiple },
        ]),
      );
      await db
        .update(shipmentOrders)
        .set({ clientId: customer, status: 'Open' })
        .where(eq(shipmentOrders.id, order.id));
      const [po] = await db
        .insert(purchaseOrders)
        .values({
          code: 'PO' + multiple,
          warehouseId,
          clientId: customer,
          vendorName: 'V',
          status: 'Pending',
          totalQuantity: 3 * multiple,
          purchasePrice: 1,
        })
        .returning();
      await db
        .insert(purchaseOrderLines)
        .values({ purchaseOrderId: po.id, productId, orderedQuantity: 3 * multiple, unitCost: 1 });
    }
    await db.update(products).set({ isKit: true, kitType: 'Kit to Order' }).where(eq(products.id, kitId));
    await db
      .insert(kitComponents)
      .values({ kitProductId: kitId, componentProductId: productId, quantity: 2 });
    for (const [clientIds, multiple] of [
      [undefined, 11],
      [[clientId], 1],
    ] as const) {
      const rows = await getAtp(db, { clientIds });
      expect(rows.find((r) => r.productId === productId)).toMatchObject({
        openSo: 5 * multiple,
        openPo: 3 * multiple,
      });
      expect(rows.find((r) => r.productId === kitId)).toMatchObject({ openSo: 2 * multiple });
    }
    expect(await getAtp(db, { clientIds: [otherClientId] })).toEqual([]);
  } finally {
    await w.close();
  }
}, 60000);
