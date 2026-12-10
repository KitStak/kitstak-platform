/**
 * F-15: on the Putaway tab each confirm left the table stale, so the next confirm on the same
 * task sent an old version and got 409 "This item changed since you opened it" until Refresh.
 * A confirm now returns what is left of the task (new quantity and version) and the worklist
 * patches its row with it, so a container can be put away pallet after pallet.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { parseGridQuery } from '@/server/query/grid-query';
import { confirmPutaway, listPutawayTasks } from '@/server/repositories/putaway-worklist';
import { createPurchaseOrder } from '@/server/repositories/purchase-orders-commands';
import { receivePurchaseOrder } from '@/server/repositories/purchase-orders-receive';
import { createVendor } from '@/server/repositories/vendors';
import { poCreateSchema, receiveBodySchema } from '@/lib/grid-defs/receiving/po-schemas';
import { vendorFormSchema } from '@/lib/grid-defs/receiving/vendors';
import { applyPutawayResult, type PutawayTaskRow } from '@/components/receiving/putaway-worklist-page';
import { createWorld, type World } from '../foundation/domain/fixtures';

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

/** A container's worth of one SKU received into the receiving location (RCV-01). */
async function container(qty: number): Promise<void> {
  const address = {
    name: 'Dock',
    line1: '1 Supply Way',
    line2: '',
    postalCode: '38118',
    city: 'Memphis',
    phone: '',
    country: 'US',
    state: 'TN',
  };
  const v = await createVendor(
    w.db,
    w.ctx,
    auth.scope,
    vendorFormSchema.parse({
      clientId: w.clientId,
      displayName: 'V F15',
      vendorName: 'V LLC',
      useShipAsBilling: true,
      shipping: address,
    }),
  );
  const po = await createPurchaseOrder(
    w.db,
    w.ctx,
    auth.scope,
    poCreateSchema.parse({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      code: 'KS-F15',
      poType: 'Purchase Order',
      poDate: '2026-12-01T15:00:00.000Z',
      vendorId: v.id,
      lines: [{ productId: w.productId, packType: 'Each', orderedQuantity: qty, unitCost: 1 }],
    }),
  );
  await receivePurchaseOrder(
    w.db,
    w.ctx,
    auth.scope,
    po.id,
    receiveBodySchema.parse({
      lines: [{ lineId: po.lines[0]?.id ?? '', quantity: qty, locationId: w.loc.receiving }],
    }),
  );
}

describe('F-15 putaway confirm keeps the row current', () => {
  it('returns the remaining quantity and version, so the next confirm on the same task succeeds', async () => {
    await container(240);
    const row = (await listPutawayTasks(w.db, auth, parseGridQuery('q=rcv-01').query)).rows[0]!;
    expect(row.qty).toBe(240);

    const first = await confirmPutaway(w.db, auth, w.ctx, {
      inventoryId: row.id,
      locationCode: 'A-01-01',
      qty: 60,
      version: row.version,
    });
    expect(first.remaining).toEqual({ id: row.id, qty: 180, version: expect.any(Number) });
    expect(first.remaining!.version).toBeGreaterThan(row.version);

    // The old table row is stale: that is the 409 the operator saw.
    await expect(
      confirmPutaway(w.db, auth, w.ctx, {
        inventoryId: row.id,
        locationCode: 'A-01-01',
        qty: 60,
        version: row.version,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // The patched row carries the new version: the next pallet goes straight through.
    const patched = applyPutawayResult({ data: [row], meta: { total: 1 } }, row.id, first.remaining);
    const next = patched.data[0]!;
    expect(next.qty).toBe(180);
    const second = await confirmPutaway(w.db, auth, w.ctx, {
      inventoryId: next.id,
      locationCode: 'A-01-01',
      qty: 60,
      version: next.version,
    });
    expect(second.remaining?.qty).toBe(120);

    // The last of it: nothing remains and the row leaves the list.
    const last = await confirmPutaway(w.db, auth, w.ctx, {
      inventoryId: row.id,
      locationCode: 'A-01-01',
      qty: 120,
      version: second.remaining!.version,
    });
    expect(last.remaining).toBeNull();
    const after = applyPutawayResult({ data: [next], meta: { total: 1 } }, row.id, null);
    expect(after.data).toEqual([]);
    expect(after.meta.total).toBe(0);
  });

  it('patches only the confirmed row and leaves other cached lists alone', () => {
    const a = { id: 'a', qty: 10, available: 10, version: 1 } as unknown as PutawayTaskRow;
    const b = { id: 'b', qty: 5, available: 5, version: 3 } as unknown as PutawayTaskRow;
    const out = applyPutawayResult({ data: [a, b], meta: { total: 2 } }, 'a', {
      id: 'a',
      qty: 4,
      version: 2,
    });
    expect(out.data.map((r) => [r.id, r.qty, r.available, r.version])).toEqual([
      ['a', 4, 4, 2],
      ['b', 5, 5, 3],
    ]);
    const other = { data: [b], meta: { total: 1 } };
    expect(applyPutawayResult(other, 'a', null)).toBe(other);
    expect(applyPutawayResult(undefined, 'a', null)).toBeUndefined();
  });
});
