/**
 * F-24: kits could only be imported as empty shells (then a second Kit-components import); the
 * location import refused "Pallet" and "Staging"; and no location import column set replenishment.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import type { ImportApplyContext } from '@/server/imports/types';
import { getImportDefinition } from '@/server/imports';
import { applyProductImport, parseKitComponents } from '@/server/repositories/products-import';
import {
  applyLocationImport,
  applyLocationUpdateImport,
  normalizeLocationType,
  normalizeReplenishmentType,
} from '@/server/repositories/locations-import';
import { getLocation } from '@/server/repositories/locations';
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

const ictx = (rowNumber = 1): ImportApplyContext => ({
  db: w.db,
  auth,
  actor: { userId: w.userId, source: 'import' },
  batchId: 'f24',
  rowNumber,
});

const componentsOf = async (kitId: string) =>
  (await w.db.select().from(schema.kitComponents).where(eq(schema.kitComponents.kitProductId, kitId)))
    .map((c) => ({ id: c.componentProductId, qty: c.quantity }))
    .sort((a, b) => a.id.localeCompare(b.id));

describe('F-24 kits in the product import', () => {
  it('reads "SKU x2; SKU:1" lists', () => {
    expect(parseKitComponents('MLT-WIDGET-01 x2; MLT-GADGET-02:1')).toEqual([
      { sku: 'MLT-WIDGET-01', quantity: 2 },
      { sku: 'MLT-GADGET-02', quantity: 1 },
    ]);
    expect(parseKitComponents('BOX-X2\nBOX-X2 * 3')).toEqual([{ sku: 'BOX-X2', quantity: 4 }]);
    expect(parseKitComponents('')).toEqual([]);
    expect(() => parseKitComponents('TWO WORDS x2')).toThrow(/not valid/);
    expect(() => parseKitComponents('SKU x0')).toThrow(/not valid/);
  });

  it('the products template has Kit Type and Kit Components; the update template does not', () => {
    const keys = (key: string) => getImportDefinition(key)?.templateColumns.map((c) => c.key) ?? [];
    expect(keys('products')).toEqual(expect.arrayContaining(['kitType', 'kitComponents']));
    expect(keys('products-update')).not.toContain('kitComponents');
  });

  it('creates a kit with its components from one row, including a component from an earlier row', async () => {
    await applyProductImport(ictx(1), {
      clientCode: 'ACME',
      sku: 'NEW-INSERT',
      name: 'Insert card',
      productType: 'Simple',
    });
    const r = await applyProductImport(ictx(2), {
      clientCode: 'ACME',
      sku: 'GIFT-BOX',
      name: 'Gift box',
      productType: 'Kit',
      kitType: 'Kit to Order',
      kitComponents: 'MLT-WIDGET-01 x2; new-insert x1',
    });
    expect(r.message).toBe('Created GIFT-BOX as Kit to Order with 2 components');
    const kit = (await w.db.select().from(schema.products).where(eq(schema.products.sku, 'GIFT-BOX')))[0]!;
    expect(kit).toMatchObject({ productCategory: 'Kit', kitType: 'Kit to Order' });
    const insert = (
      await w.db.select().from(schema.products).where(eq(schema.products.sku, 'NEW-INSERT'))
    )[0]!;
    expect(await componentsOf(kit.id)).toEqual(
      [
        { id: w.productId, qty: 2 },
        { id: insert.id, qty: 1 },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it('rejects an unknown component and kit columns on a simple product', async () => {
    await expect(
      applyProductImport(ictx(), {
        clientCode: 'ACME',
        sku: 'KIT-X',
        name: 'x',
        productType: 'Kit',
        kitComponents: 'NOPE-1 x1',
      }),
    ).rejects.toThrow(/NOPE-1/);
    await expect(
      applyProductImport(ictx(), {
        clientCode: 'ACME',
        sku: 'SIMPLE-X',
        name: 'x',
        productType: 'Simple',
        kitComponents: 'MLT-WIDGET-01 x1',
      }),
    ).rejects.toThrow(/Set Product Type to Kit/);
  });
});

describe('F-24 location import words', () => {
  it('accepts Pallet and Staging as location types', () => {
    expect(normalizeLocationType('Pallet')).toBe('Racks');
    expect(normalizeLocationType('Pallet rack')).toBe('Racks');
    expect(normalizeLocationType('Staging')).toBe('Floor');
    expect(normalizeReplenishmentType('Pick face')).toBe('Target');
    expect(normalizeReplenishmentType('Reserve')).toBe('Source');
    expect(normalizeReplenishmentType('None')).toBeNull();
    expect(() => normalizeReplenishmentType('sometimes')).toThrow(/Target/);
  });

  it('imports a staging lane and sets replenishment on create and in bulk update', async () => {
    const r = await applyLocationImport(ictx(), {
      warehouseCode: 'MLT1',
      code: 'STG-01',
      locationType: 'Staging',
      areaType: 'Shipping',
    });
    expect(await getLocation(w.db, auth, r.entityId ?? '')).toMatchObject({
      locationType: 'Floor',
      replenishmentType: null,
    });
    const pf = await applyLocationImport(ictx(), {
      warehouseCode: 'MLT1',
      code: 'PF-01',
      locationType: 'Pallet',
      areaType: 'Pick',
      replenishmentType: 'Target',
    });
    expect((await getLocation(w.db, auth, pf.entityId ?? '')).replenishmentType).toBe('Target');
    await applyLocationUpdateImport(ictx(), {
      warehouseCode: 'MLT1',
      code: 'PF-01',
      replenishmentType: 'Source',
    });
    expect((await getLocation(w.db, auth, pf.entityId ?? '')).replenishmentType).toBe('Source');
  });
});
