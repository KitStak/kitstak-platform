/** Deleted orders are left out of the numbers of a client and a warehouse, and block neither (F-209). */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import * as schema from '@/server/db/schema';
import { createOrder } from '@/server/domain/orders';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { clientKpis, listClients, setClientStatus } from '@/server/repositories/clients';
import { openWorkOf } from '@/server/repositories/warehouses';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

describe('deleted orders in the client and warehouse numbers (F-209)', () => {
  let w: World;
  let auth: AuthContext;
  beforeEach(async () => {
    w = await createWorld();
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  });
  afterEach(() => w.close());

  const numbers = async () => {
    const row = (await listClients(w.db, auth, EMPTY_GRID_QUERY)).rows.find((r) => r.id === w.clientId)!;
    const kpis = await clientKpis(w.db, auth, w.clientId);
    const work = await openWorkOf(w.db, w.warehouseId);
    return [row.openOrders, row.totalOrders, kpis.openOrders, kpis.orders30d, work.orders].map(Number);
  };

  it('counts an order until it is deleted, and then lets the client be deactivated', async () => {
    const kept = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    const gone = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    expect(await numbers()).toEqual([2, 2, 2, 2, 2]);

    const remove = (id: string) =>
      w.db
        .update(schema.shipmentOrders)
        .set({ deletedAt: new Date().toISOString() })
        .where(eq(schema.shipmentOrders.id, id));
    await remove(gone.id);
    expect(await numbers()).toEqual([1, 1, 1, 1, 1]);

    const actor = { userId: w.userId, source: 'Web' };
    const refused = await setClientStatus(w.db, auth, actor, [w.clientId], 'Inactive');
    expect(refused.failed).toHaveLength(1);
    await remove(kept.id);
    const done = await setClientStatus(w.db, auth, actor, [w.clientId], 'Inactive');
    expect(done.failed).toHaveLength(0);
  });
});
