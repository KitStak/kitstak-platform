/**
 * F-42: putaway "Best" suggestions never point at receiving, packing, shipping or returns
 * staging locations. The rule reads the location's area type and role, not its code.
 */
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { suggestLocations } from '@/server/domain/putaway';
import { createWorld, locationRow, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

const mk = async (code: string, extra: Partial<typeof schema.locations.$inferInsert>) =>
  (
    await w.db
      .insert(schema.locations)
      .values(locationRow(w.warehouseId, code, extra))
      .returning()
  )[0].id;

const suggest = async () =>
  await suggestLocations(w.db, {
    warehouseId: w.warehouseId,
    productId: w.productId,
    qty: 2,
    isReceiving: true,
    fromLocationId: w.loc.receiving,
  });

describe('putaway suggestions skip staging locations', () => {
  it('never suggests receiving, packing, shipping, loading or returns areas, whatever the code', async () => {
    // Neutral codes, so only the area type or role can rule them out.
    const staging = [
      await mk('Z-01', { type: 'Reserve', areaType: 'Packing', walkingPathPriority: 0 }),
      await mk('Z-02', { type: 'Shipping', areaType: 'Shipment', walkingPathPriority: 0 }),
      await mk('Z-03', { type: 'Shipping', areaType: 'Loading', walkingPathPriority: 0 }),
      await mk('Z-04', { type: 'Returns', areaType: 'Returns', walkingPathPriority: 0 }),
      await mk('Z-05', { type: 'Receiving', areaType: 'Receiving', walkingPathPriority: 0 }),
    ];
    // A storage location whose code looks like staging is still a valid destination.
    const storage = await mk('PACK-SHELF', { areaType: 'Storage', walkingPathPriority: 0 });
    const r = await suggest();
    const ids = r.suggestions.map((s) => s.locationId);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toContain(storage);
    for (const id of [...staging, w.loc.pack, w.loc.ship, w.loc.returns, w.loc.receiving, w.loc.pick])
      expect(ids).not.toContain(id);
  });

  it('returns no suggestion, so no Best chip, when only staging locations are free', async () => {
    await w.db
      .update(schema.locations)
      .set({ isLocked: true })
      .where(inArray(schema.locations.id, [w.loc.storageA, w.loc.storageB]));
    const r = await suggest();
    expect(r.suggestions).toEqual([]);
    const pack = await w.db.select().from(schema.locations).where(eq(schema.locations.id, w.loc.pack));
    expect(pack[0]?.isLocked).toBe(false);
  });
});
