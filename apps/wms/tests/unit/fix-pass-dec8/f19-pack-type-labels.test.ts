/**
 * F-19: quantities were all called "units" although they were cases ("15 lines · 2,400 units
 * selected", "23,040 units waiting" beside "2,880 Case" rows, "600 free units move"), the location
 * capacity quantity had no unit, and an imported area type "Pick" silently became "Picking".
 *  - quantities are labelled with their pack type, and stored units read as whole packs;
 *  - the putaway list counts a Case bucket in cases, and moves part cases in full;
 *  - location capacity says units or packs; an area type mapping is said in the import result.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { locationCapacityLabel } from '@/lib/grid-defs/facility/locations';
import { formatPackQty, formatPackTotals, packBreakdown, sumByPack, unitTotalsByPack } from '@/lib/pack-qty';
import { parseGridQuery } from '@/server/query/grid-query';
import { areaTypeMappingNote } from '@/server/repositories/locations-import';
import {
  bulkPutaway,
  confirmPutaway,
  confirmPutawaySchema,
  listPutawayTasks,
} from '@/server/repositories/putaway-worklist';
import { and, eq } from 'drizzle-orm';
import { createWorld, type World } from '../foundation/domain/fixtures';

describe('F-19 pack type labels', () => {
  it('totals quantities per pack type instead of calling them units', () => {
    const lines = [
      { packType: 'Case', qty: 2000 },
      { packType: 'Case', qty: 400 },
      { packType: 'Each', qty: 30 },
    ];
    expect(formatPackTotals(sumByPack(lines))).toBe('2,400 Case, 30 Each');
    expect(formatPackTotals(sumByPack([]))).toBe('0');
    expect(formatPackQty(600, 'Case')).toBe('600 Case');
    expect(formatPackQty(3, null)).toBe('3 Each');
  });

  it('reads stored units as whole packs plus loose units', () => {
    expect(packBreakdown(2880, 'Case', 12, 'Each')).toBe('240 Case');
    expect(packBreakdown(2884, 'Case', 12, 'Each')).toBe('240 Case + 4 Each');
    expect(packBreakdown(5, 'Case', 12, 'Each')).toBe('5 Each');
    // A pack not set up on the product (1 unit) keeps its own name.
    expect(packBreakdown(2880, 'Case', 1, 'Each')).toBe('2,880 Case');
    expect(
      formatPackTotals(
        unitTotalsByPack([
          { packType: 'Case', unitsPerPack: 8, baseUnit: 'Each', units: 23_040 },
          { packType: 'Case', unitsPerPack: 12, baseUnit: 'Each', units: 30 },
          { packType: 'Each', unitsPerPack: 1, baseUnit: 'Each', units: 4 },
        ]),
      ),
    ).toBe('2,882 Case, 10 Each');
  });

  it('gives location capacity a unit', () => {
    expect(locationCapacityLabel('Maximum Unit Quantity', 500)).toBe('Maximum unit quantity: 500 units');
    expect(locationCapacityLabel('Maximum Pack Quantity', 1200)).toBe('Maximum pack quantity: 1,200 packs');
    expect(locationCapacityLabel('None', 0)).toBe('None (unit limit off)');
  });

  it('says when an imported area type is saved under another name', () => {
    expect(areaTypeMappingNote('Pick')).toBe('Area type Pick saved as Picking');
    expect(areaTypeMappingNote('Reserve')).toBe('Area type Reserve saved as Storage');
    expect(areaTypeMappingNote('picking')).toBeNull();
    expect(areaTypeMappingNote('Storage')).toBeNull();
  });
});

describe('F-19 putaway counts cases', () => {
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
    await w.db
      .insert(schema.productPackTypes)
      .values([{ productId: w.productId, packType: 'Case', kind: 'Hierarchical', uomQty: 12 }]);
    // 2 cases and 6 loose units of a 12-unit Case in the receiving location.
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.receiving,
      qty: 30,
      packType: 'Case',
    });
  });
  afterEach(() => w.close());

  const stockAt = async (locationId: string) =>
    (
      await w.db
        .select()
        .from(schema.inventory)
        .where(and(eq(schema.inventory.locationId, locationId), eq(schema.inventory.productId, w.productId)))
    ).reduce((n, r) => n + r.onHand, 0);

  it('lists the bucket as cases with its units per case, and totals by pack type', async () => {
    const list = await listPutawayTasks(w.db, auth, parseGridQuery('').query);
    const row = list.rows.find((r) => r.productId === w.productId);
    expect(row).toMatchObject({ qty: 30, packType: 'Case', unitsPerPack: 12, packQty: 2, baseUnit: 'Each' });
    expect(packBreakdown(row!.qty, row!.packType, row!.unitsPerPack, row!.baseUnit)).toBe('2 Case + 6 Each');
    expect(formatPackTotals(unitTotalsByPack(list.packs))).toBe('2 Case, 6 Each');
  });

  it('moves a quantity in cases, and the whole bucket (part case included) in full', async () => {
    const id = (await listPutawayTasks(w.db, auth, parseGridQuery('').query)).rows[0]!.id;
    await confirmPutaway(
      w.db,
      auth,
      w.ctx,
      confirmPutawaySchema.parse({ inventoryId: id, locationCode: 'A-01-01', qty: 1 }),
    );
    expect(await stockAt(w.loc.storageA)).toBe(12);
    expect(await stockAt(w.loc.receiving)).toBe(18);
    // Bulk putaway used to send the 18 units as 18 cases (216 units) and failed.
    const res = await bulkPutaway(w.db, auth, w.ctx, {
      items: [{ inventoryId: id }],
      locationCode: 'A-01-01',
    });
    expect(res.failed).toEqual([]);
    expect(await stockAt(w.loc.receiving)).toBe(0);
    expect(await stockAt(w.loc.storageA)).toBe(30);
  });

  it('the Put away dialog can ask for the whole bucket', () => {
    expect(confirmPutawaySchema.safeParse({ inventoryId: 'x', locationCode: 'A', all: true }).success).toBe(
      true,
    );
    expect(confirmPutawaySchema.safeParse({ inventoryId: 'x', locationCode: 'A' }).success).toBe(false);
  });
});
