/**
 * F-24: a multi-row Transfer Product sends each row to its own destination in one request. Each
 * row is checked like a single transfer and answers on its own; a failing row leaves the rest.
 */
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { BULK_TRANSFER_ONTO_ROW, bulkTransferProduct } from '@/server/repositories/inventory-commands';
import { POST } from '@/app/api/inventory/transfer-product/bulk/route';
import {
  bulkBlockedReason,
  bulkOutcomes,
  bulkTransferItems,
  rowTarget,
} from '@/components/inventory/transfer-product-drawer';
import { locationRow } from '../foundation/domain/fixtures';
import {
  call,
  closeWorld,
  cookieFor,
  current,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

beforeEach(async () => {
  await openWorld();
});
afterEach(() => closeWorld());
afterAll(() => removeFilesRoot());

async function location(code: string, warehouseId = current().warehouseId, extra = {}) {
  return (
    await current()
      .db.insert(schema.locations)
      .values(locationRow(warehouseId, code, extra))
      .returning()
  )[0].id;
}

/** One bucket of `qty` Each at `locationId`; returns its inventory id. */
async function bucket(locationId: string, qty: number, productId = current().productId): Promise<string> {
  const w = current();
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId,
    locationId,
    qty,
    packType: 'Each',
  });
  return (
    await w.db
      .select({ id: schema.inventory.id })
      .from(schema.inventory)
      .where(and(eq(schema.inventory.locationId, locationId), eq(schema.inventory.productId, productId)))
  )[0]!.id;
}

const onHandAt = async (locationId: string) =>
  (
    await current().db.select().from(schema.inventory).where(eq(schema.inventory.locationId, locationId))
  ).reduce((s, r) => s + r.onHand, 0);

describe('F-24 bulkTransferProduct', () => {
  it('moves each row to its own destination in one call', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    const b = await bucket(w.loc.storageB, 4, w.product2Id);
    const p01 = await location('P01');
    const p02 = await location('P02');

    const res = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: a, target: { kind: 'location', id: p01 } },
        { inventoryId: b, target: { kind: 'location', id: p02 } },
      ],
    });
    expect([...res.succeeded].sort()).toEqual([a, b].sort());
    expect(res.failed).toEqual([]);
    expect(res.moved.map((m) => [m.id, m.to, m.qty])).toEqual(
      expect.arrayContaining([
        [a, 'P01', 10],
        [b, 'P02', 4],
      ]),
    );
    expect(await onHandAt(p01)).toBe(10);
    expect(await onHandAt(p02)).toBe(4);
    expect(await onHandAt(w.loc.storageA)).toBe(0);
  });

  it('reports a row whose destination is in another warehouse and still moves the others', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    const b = await bucket(w.loc.storageB, 4, w.product2Id);
    const p01 = await location('P01');
    const reno = await location('RNO-01', w.otherWarehouseId);

    const res = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: a, target: { kind: 'location', id: p01 } },
        { inventoryId: b, target: { kind: 'location', id: reno } },
      ],
    });
    expect(res.succeeded).toEqual([a]);
    expect(res.failed).toEqual([
      expect.objectContaining({ id: b, message: expect.stringContaining('another warehouse') }),
    ]);
    expect(await onHandAt(reno)).toBe(0);
    expect(await onHandAt(w.loc.storageB)).toBe(4);
    expect(await onHandAt(p01)).toBe(10);
  });

  it('applies the single transfer rules per row: same place, stale version, missing destination', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    const b = await bucket(w.loc.storageB, 4, w.product2Id);
    const c = await bucket(w.loc.pick, 2);
    const res = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: a, target: { kind: 'location', id: w.loc.storageA } },
        { inventoryId: b, target: { kind: 'location', id: w.loc.storageA }, version: 99 },
        { inventoryId: c, target: { kind: 'location', id: 'no-such-location' } },
      ],
    });
    expect(res.succeeded).toEqual([]);
    expect(res.failed.map((f) => [f.id, f.code])).toEqual([
      [a, 'VALIDATION'],
      [b, 'CONFLICT'],
      [c, 'NOT_FOUND'],
    ]);
  });

  it('keeps out-of-scope rows out: a row in a warehouse the person cannot see is not found', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    const p01 = await location('P01');
    const noLinks = { ...w.ctx, scope: { warehouseIds: [], clientIds: 'all' as const } };
    const res = await bulkTransferProduct(w.db, noLinks, {
      items: [{ inventoryId: a, target: { kind: 'location', id: p01 } }],
    });
    expect(res.failed).toEqual([expect.objectContaining({ id: a, code: 'NOT_FOUND' })]);
    expect(await onHandAt(p01)).toBe(0);
  });

  it('refuses a row sent onto another selected row of the same product; that row still moves', async () => {
    const w = current();
    const versionOf = async (id: string) =>
      (await w.db.select().from(schema.inventory).where(eq(schema.inventory.id, id)))[0]!.version;
    // A (10) goes to where B (4) sits, B goes on to P02. Merged, B would fail its version check.
    const a = await bucket(w.loc.storageA, 10);
    const b = await bucket(w.loc.storageB, 4);
    const p02 = await location('P02');
    const withVersions = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: a, target: { kind: 'location', id: w.loc.storageB }, version: await versionOf(a) },
        { inventoryId: b, target: { kind: 'location', id: p02 }, version: await versionOf(b) },
      ],
    });
    expect(withVersions.failed).toEqual([
      expect.objectContaining({ id: a, code: 'RULE_VIOLATION', message: BULK_TRANSFER_ONTO_ROW }),
    ]);
    expect(withVersions.succeeded).toEqual([b]);
    expect(await onHandAt(p02)).toBe(4);
    expect(await onHandAt(w.loc.storageA)).toBe(10);

    // Without versions, E would have carried A along to P04: A is refused, E moves only its own 5.
    const p03 = await location('P03');
    const p04 = await location('P04');
    const e = await bucket(p03, 5);
    const without = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: a, target: { kind: 'location', id: p03 } },
        { inventoryId: e, target: { kind: 'location', id: p04 } },
      ],
    });
    expect(without.failed.map((f) => [f.id, f.message])).toEqual([[a, BULK_TRANSFER_ONTO_ROW]]);
    expect(without.succeeded).toEqual([e]);
    expect(await onHandAt(p04)).toBe(5);
    expect(await onHandAt(w.loc.storageA)).toBe(10);

    // Another product at that place does not merge, so it is not refused.
    const p05 = await location('P05');
    const p06 = await location('P06');
    const g = await bucket(p05, 1);
    const h = await bucket(w.loc.pick, 3, w.product2Id);
    const other = await bulkTransferProduct(w.db, w.ctx, {
      items: [
        { inventoryId: h, target: { kind: 'location', id: p05 } },
        { inventoryId: g, target: { kind: 'location', id: p06 } },
      ],
    });
    expect(other.failed).toEqual([]);
    expect(await onHandAt(p05)).toBe(3);
    expect(await onHandAt(p06)).toBe(1);
  });

  it('refuses the same row twice', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    await expect(
      bulkTransferProduct(w.db, w.ctx, {
        items: [
          { inventoryId: a, target: { kind: 'location', id: w.loc.storageB } },
          { inventoryId: a, target: { kind: 'location', id: w.loc.pick } },
        ],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('F-24 POST /api/inventory/transfer-product/bulk', () => {
  it('needs Transfer Product: a viewer is refused and nothing moves', async () => {
    const w = current();
    const a = await bucket(w.loc.storageA, 10);
    const p01 = await location('P01');
    const body = { items: [{ inventoryId: a, target: { kind: 'location', id: p01 } }] };
    const viewer = await call(
      POST,
      req('POST', '/api/inventory/transfer-product/bulk', { cookie: await cookieFor(w.viewerId), body }),
    );
    expect(viewer.status).toBe(403);
    expect(await onHandAt(p01)).toBe(0);

    const admin = await call(
      POST,
      req('POST', '/api/inventory/transfer-product/bulk', { cookie: await cookieFor(w.userId), body }),
    );
    expect(admin.status).toBe(200);
    expect(admin.data).toMatchObject({ succeeded: [a], failed: [] });
    expect(await onHandAt(p01)).toBe(10);
  });

  it('validates the body (400)', async () => {
    const res = await call(
      POST,
      req('POST', '/api/inventory/transfer-product/bulk', {
        cookie: await cookieFor(current().userId),
        body: { items: [] },
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe('F-24 bulk transfer drawer helpers', () => {
  const shared = { kind: 'location' as const, id: 'L1' };
  const own = { kind: 'lp' as const, id: 'LP9' };
  const rows = [
    { id: 'r1', version: 1, sku: 'A', location: 'S1', freePackQty: 5, packType: 'Each' },
    { id: 'r2', version: 3, sku: 'B', location: 'S2', freePackQty: 2, packType: 'Case' },
  ];

  it('a row uses its own destination, else the shared one', () => {
    expect(rowTarget('r1', shared, { r2: own })).toEqual(shared);
    expect(rowTarget('r2', shared, { r2: own })).toEqual(own);
    expect(rowTarget('r1', null, {})).toBeNull();
    expect(bulkTransferItems(rows, shared, { r2: own })).toEqual([
      { inventoryId: 'r1', target: shared, version: 1 },
      { inventoryId: 'r2', target: own, version: 3 },
    ]);
    expect(bulkTransferItems(rows, null, { r2: own })).toEqual([
      { inventoryId: 'r2', target: own, version: 3 },
    ]);
  });

  it('blocks until every row has a destination and every check passes', () => {
    const base = { mixedWarehouses: false, remaining: rows, overrides: {}, sharedCheck: null, rowBlocks: {} };
    expect(bulkBlockedReason({ ...base, shared: null })).toBe('Pick where to move it');
    expect(bulkBlockedReason({ ...base, shared: null, overrides: { r2: own } })).toBe(
      'Pick where to move 1 row',
    );
    expect(
      bulkBlockedReason({
        ...base,
        shared,
        sharedCheck: { blocking: 'Locked by count CNT-1', checking: false },
      }),
    ).toBe('Locked by count CNT-1');
    expect(
      bulkBlockedReason({ ...base, shared, overrides: { r2: own }, rowBlocks: { r2: 'Only 1 SKU' } }),
    ).toBe('B @ S2: Only 1 SKU');
    expect(bulkBlockedReason({ ...base, shared, mixedWarehouses: true })).toContain('different warehouses');
    expect(bulkBlockedReason({ ...base, shared })).toBeNull();
  });

  it('reads the per-row answer', () => {
    expect(
      bulkOutcomes(rows, {
        succeeded: ['r1'],
        failed: [{ id: 'r2', code: 'RULE_VIOLATION', message: 'Location P9 belongs to another warehouse.' }],
        moved: [{ id: 'r1', to: 'P01' }],
      }),
    ).toEqual([
      { id: 'r1', ok: true, message: '5 Each moved to P01' },
      { id: 'r2', ok: false, message: 'Location P9 belongs to another warehouse.' },
    ]);
  });
});
