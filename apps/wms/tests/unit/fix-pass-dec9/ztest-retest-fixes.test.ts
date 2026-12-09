/**
 * Fixes from the Dec 9 ZTEST production retest:
 * - F-61: the orders grid Carrier column names a KitStak Sandbox account, not "UPS"; the Carrier
 *   filter still matches carrier codes.
 * - F-04: a quarantined Stock bucket reads "Quarantined" on the inventory screens.
 * - Kit to Order ATP in the order wizard is the kits its components can build, like the product page.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel } from '@/server/domain/shipping';
import { EMPTY_GRID_QUERY, type GridQuery } from '@/server/query/grid-query';
import { listOrders } from '@/server/repositories/orders';
import { productFacts } from '@/server/repositories/orders-wizard';
import { buildableFrom } from '@/server/repositories/kit-buildable';
import { displayInventoryStatus, QUARANTINE_DAMAGE_REASON } from '@/lib/quarantine';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
const scope = () => ({ warehouseIds: [w.warehouseId], clientIds: 'all' as const });
const q = (over: Partial<GridQuery> = {}): GridQuery => ({ ...EMPTY_GRID_QUERY, ...over });
const stock = async (productId: string, qty: number, locationId = w.loc.storageA) =>
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId,
    locationId,
    qty,
  });

describe('displayInventoryStatus (F-04)', () => {
  it('names a quarantine hold on Stock', () => {
    expect(displayInventoryStatus('Stock', QUARANTINE_DAMAGE_REASON)).toBe('Quarantined');
  });

  it('leaves other damage reasons and statuses alone', () => {
    expect(displayInventoryStatus('Stock', 'Crushed')).toBe('Stock');
    expect(displayInventoryStatus('Stock', null)).toBe('Stock');
    expect(displayInventoryStatus('Allocated', QUARANTINE_DAMAGE_REASON)).toBe('Allocated');
  });
});

describe('buildableFrom', () => {
  it('is the scarcest component in whole kits', () => {
    const bom = [
      { productId: 'a', quantity: 2 },
      { productId: 'b', quantity: 1 },
    ];
    expect(buildableFrom(bom, (id) => (id === 'a' ? 7 : 5))).toBe(3);
    expect(buildableFrom(bom, () => 0)).toBe(0);
  });

  it('is 0 for an empty or zero-quantity BOM', () => {
    expect(buildableFrom([], () => 10)).toBe(0);
    expect(buildableFrom([{ productId: 'a', quantity: 0 }], () => 10)).toBe(0);
  });
});

describe('on the server', () => {
  beforeEach(async () => {
    w = await createWorld();
  }, 60_000);
  afterEach(() => w.close());

  it('orders grid Carrier names the sandbox account and the filter still takes carrier codes', async () => {
    await w.db
      .update(schema.carrierConnections)
      .set({ setupName: 'BG-TEST Sandbox Carrier' })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    await stock(w.productId, 1);
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    await createLabel(
      w.db,
      w.ctx,
      {
        orderId: o.id,
        carrierConnectionId: w.carrierConnectionId,
        carrierServiceId: w.serviceIds.ground,
        packages: [{ weightOz: 20, length: 10, width: 8, height: 4 }],
      },
      { files: w.files },
    );
    const stored = (
      await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, o.id)).limit(1)
    )[0]?.carrier;
    expect(stored).toBeTruthy();

    const rows = (await listOrders(w.db, scope(), { view: 'backlog', query: q() })).rows;
    expect(rows.find((r) => r.id === o.id)).toMatchObject({ carrier: 'BG-TEST Sandbox Carrier' });

    const filtered = await listOrders(w.db, scope(), {
      view: 'backlog',
      query: q({ filters: [{ field: 'carrier', op: 'in', values: [String(stored)] }] }),
    });
    expect(filtered.rows.map((r) => r.id)).toContain(o.id);
  });

  it('Kit to Order ATP in the order wizard is the kits its components can build', async () => {
    const kitId = (
      await w.db
        .insert(schema.products)
        .values({
          clientId: w.clientId,
          sku: 'ZT-KTO',
          barcode: 'ZT-KTO',
          name: 'Kit to order',
          category: 'General',
          weightOz: 0,
          lengthIn: 6,
          widthIn: 4,
          heightIn: 4,
          price: 40,
          status: 'Active',
          isKit: true,
          productCategory: 'Kit',
          kitType: 'Kit to Order',
        })
        .returning()
    )[0].id;
    await w.db.insert(schema.kitComponents).values([
      { kitProductId: kitId, componentProductId: w.productId, quantity: 2 },
      { kitProductId: kitId, componentProductId: w.product2Id, quantity: 1 },
    ]);
    await stock(w.productId, 7);
    await stock(w.product2Id, 5);

    const facts = await productFacts(w.db, scope(), {
      ids: [kitId, w.productId],
      warehouseId: w.warehouseId,
    });
    expect(facts.find((f) => f.id === kitId)).toMatchObject({ atp: 3, allocatable: 3 });
    expect(facts.find((f) => f.id === w.productId)).toMatchObject({ atp: 7, allocatable: 7 });
  });
});
