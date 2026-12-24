// CFG-10 (CONFIGURATION_MATRIX.md section 4.2): the WMS scoped users S-1, S-2 and S-3, on shipment
// orders. The scope is read from the person's own links (`getScope`), then the order repositories
// answer with it, the way `GET /api/orders` and `GET /api/orders/[id]` do: the route turns a missing
// order into 404, so an order outside the scope reads as missing, never as forbidden.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { assertInScope, getScope, narrowScope, type Scope } from '@/server/auth/scope';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { findOrderRow, getOrderDetail, listOrders, ordersByIds } from '@/server/repositories/orders';
import { getPurchaseOrder, listPurchaseOrders } from '@/server/repositories/purchase-orders';
import { getReceipt, listReceipts } from '@/server/repositories/receipts';
import type { AuthContext } from '@/server/auth/context';
import { createOrder, createOrderBodySchema } from '@/server/repositories/orders-commands';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let ks2: string;
/** Orders by warehouse and client: MLT1 for ACME and BETA, KS2 for ACME. */
let order: { mlt1Acme: string; mlt1Beta: string; ks2Acme: string };

type Role = (typeof schema.users.$inferSelect)['role'];

async function person(role: Role, allClients: boolean, warehouses: string[], clients: string[] = []) {
  const id = (
    await w.db
      .insert(schema.users)
      .values({ email: `${randomUUID()}@test.io`, name: 'Scoped', passwordHash: 'x', role, allClients })
      .returning()
  )[0]!.id;
  if (warehouses.length)
    await w.db
      .insert(schema.userWarehouses)
      .values(warehouses.map((warehouseId) => ({ userId: id, warehouseId })));
  if (clients.length)
    await w.db.insert(schema.userClients).values(clients.map((clientId) => ({ userId: id, clientId })));
  return { id, role, allClients };
}

const listed = async (scope: Scope) =>
  (await listOrders(w.db, scope, { view: 'backlog', query: { ...EMPTY_GRID_QUERY, pageSize: 50 } })).rows
    .map((row) => row.id)
    .sort();

beforeEach(async () => {
  w = await createWorld();
  ks2 = (
    await w.db
      .insert(schema.warehouses)
      .values({ code: 'KS2', name: 'Kansas', addressLine: '2 Main St', city: 'Olathe', state: 'KS' })
      .returning()
  )[0]!.id;
  const made = await createOrder(
    w.db,
    w.ctx,
    createOrderBodySchema.parse(
      orderInput(w, [{ productId: w.productId, quantity: 1 }], { code: 'SO-MLT1-ACME' }),
    ),
  );
  const base = (
    await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, made.id)).limit(1)
  )[0]!;
  const copy = async (code: string, over: Partial<typeof base>) =>
    (
      await w.db
        .insert(schema.shipmentOrders)
        .values({ ...base, id: randomUUID(), code, ...over })
        .returning()
    )[0]!.id;
  order = {
    mlt1Acme: made.id,
    mlt1Beta: await copy('SO-MLT1-BETA', { clientId: w.otherClientId }),
    ks2Acme: await copy('SO-KS2-ACME', { warehouseId: ks2 }),
  };
});
afterEach(() => w.close());

describe('S-1: a WMS user linked to MLT1 and a KS2 order', () => {
  it('reads the KS2 order as missing by id and by code, and keeps reading the MLT1 order', async () => {
    const scope = await getScope(w.db, await person('operator', true, [w.warehouseId]));
    expect(scope.warehouseIds).toEqual([w.warehouseId]);
    expect(await findOrderRow(w.db, scope, order.ks2Acme)).toBeNull();
    expect(await findOrderRow(w.db, scope, 'SO-KS2-ACME')).toBeNull();
    expect(await getOrderDetail(w.db, { scope }, order.ks2Acme)).toBeNull();
    expect((await findOrderRow(w.db, scope, order.mlt1Acme))?.id).toBe(order.mlt1Acme);
  });

  it('lists and bulk selects only MLT1 orders', async () => {
    const scope = await getScope(w.db, await person('manager', true, [w.warehouseId]));
    expect(await listed(scope)).toEqual([order.mlt1Acme, order.mlt1Beta].sort());
    expect((await ordersByIds(w.db, scope, Object.values(order))).map((row) => row.id).sort()).toEqual(
      [order.mlt1Acme, order.mlt1Beta].sort(),
    );
  });

  it('cannot reach KS2 by asking for it in the header context', async () => {
    const scope = await getScope(w.db, await person('operator', true, [w.warehouseId]));
    expect(narrowScope(scope, ks2).warehouseIds).toEqual([w.warehouseId]);
  });

  it('answers NOT_FOUND, not FORBIDDEN, for a loaded KS2 record', async () => {
    const scope = await getScope(w.db, await person('operator', true, [w.warehouseId]));
    expect(() => assertInScope(scope, { warehouseId: ks2 }, 'Shipment order')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('an admin is not scoped by links: both warehouses read', async () => {
    const scope = await getScope(w.db, await person('admin', true, [w.warehouseId]));
    expect(await listed(scope)).toEqual(Object.values(order).sort());
  });
});

describe('S-2: a WMS user with a profile and no warehouse links', () => {
  it.each(['manager', 'operator', 'viewer'] as const)('%s sees no warehouse and no order', async (role) => {
    const scope = await getScope(w.db, await person(role, true, []));
    expect(scope).toEqual({ warehouseIds: [], clientIds: 'all' });
    expect(await listed(scope)).toEqual([]);
    for (const id of Object.values(order)) expect(await findOrderRow(w.db, scope, id)).toBeNull();
  });
});

describe('S-3: a WMS client user for one client', () => {
  it('lists only the orders of that client, in the warehouses they are linked to', async () => {
    const scope = await getScope(w.db, await person('viewer', false, [w.warehouseId, ks2], [w.clientId]));
    expect(scope.clientIds).toEqual([w.clientId]);
    expect(await listed(scope)).toEqual([order.mlt1Acme, order.ks2Acme].sort());
  });

  it('reads another client order as missing, by id and by code', async () => {
    const scope = await getScope(w.db, await person('viewer', false, [w.warehouseId], [w.clientId]));
    expect(await findOrderRow(w.db, scope, order.mlt1Beta)).toBeNull();
    expect(await findOrderRow(w.db, scope, 'SO-MLT1-BETA')).toBeNull();
    expect(await getOrderDetail(w.db, { scope }, order.mlt1Beta)).toBeNull();
  });

  it('cannot widen to another client in the header context', async () => {
    const scope = await getScope(w.db, await person('viewer', false, [w.warehouseId], [w.clientId]));
    expect(narrowScope(scope, null, w.otherClientId).clientIds).toEqual([w.clientId]);
  });

  it('a client user with no client links sees no order at all', async () => {
    const scope = await getScope(w.db, await person('viewer', false, [w.warehouseId], []));
    expect(scope.clientIds).toEqual([]);
    expect(await listed(scope)).toEqual([]);
  });
});

describe('S-1 and S-3 on inbound: purchase orders and receipts', () => {
  let masterId = 0;
  const inbound = async (key: string, warehouseId: string, clientId: string) => {
    const po = (
      await w.db
        .insert(schema.purchaseOrders)
        .values({
          code: `PO-${key}`,
          warehouseId,
          clientId,
          vendorName: 'Vendor',
          status: 'Pending',
          totalQuantity: 1,
          purchasePrice: 1,
        })
        .returning()
    )[0]!.id;
    const receipt = (
      await w.db
        .insert(schema.receipts)
        .values({
          masterId: ++masterId,
          type: 'Purchase Order',
          warehouseId,
          clientId,
          productId: w.productId,
          packType: 'Unit',
          quantity: 1,
          uomQuantity: 1,
          locationId: w.loc.receiving,
          receivedBy: w.userId,
        })
        .returning()
    )[0]!.id;
    return { po, receipt };
  };
  const seen = async (scope: Scope) => {
    const auth = { viewScope: scope } as AuthContext;
    const query = { ...EMPTY_GRID_QUERY, pageSize: 50 };
    return {
      pos: (await listPurchaseOrders(w.db, auth, query)).rows.map((row) => row.id).sort(),
      receipts: (await listReceipts(w.db, auth, query)).rows.map((row) => row.id).sort(),
    };
  };
  const missing = { code: 'NOT_FOUND' };

  it('a person linked to MLT1 lists only MLT1 and reads a KS2 record as missing', async () => {
    const mlt1 = await inbound('MLT1', w.warehouseId, w.clientId);
    const far = await inbound('KS2', ks2, w.clientId);
    const scope = await getScope(w.db, await person('operator', true, [w.warehouseId]));
    expect(await seen(scope)).toEqual({ pos: [mlt1.po], receipts: [mlt1.receipt] });
    await expect(getPurchaseOrder(w.db, scope, far.po)).rejects.toMatchObject(missing);
    await expect(getReceipt(w.db, scope, far.receipt)).rejects.toMatchObject(missing);
    expect((await getPurchaseOrder(w.db, scope, mlt1.po)).id).toBe(mlt1.po);
    expect((await getReceipt(w.db, scope, mlt1.receipt)).id).toBe(mlt1.receipt);
  });

  it('a client user lists only their client and reads the record of another client as missing', async () => {
    const mine = await inbound('ACME', w.warehouseId, w.clientId);
    const theirs = await inbound('BETA', w.warehouseId, w.otherClientId);
    const scope = await getScope(w.db, await person('viewer', false, [w.warehouseId], [w.clientId]));
    expect(await seen(scope)).toEqual({ pos: [mine.po], receipts: [mine.receipt] });
    await expect(getPurchaseOrder(w.db, scope, theirs.po)).rejects.toMatchObject(missing);
    await expect(getReceipt(w.db, scope, theirs.receipt)).rejects.toMatchObject(missing);
  });
});
