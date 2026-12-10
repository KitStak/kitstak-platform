/** PO numbers follow Settings › Auto code generation: the wizard is offered the next code, saving uses it up. */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { sequences } from '@/server/domain';
import {
  createPurchaseOrder,
  nextPurchaseOrderCode,
} from '@/server/repositories/purchase-orders-commands';
import { createVendor } from '@/server/repositories/vendors';
import { poCreateSchema } from '@/lib/grid-defs/receiving/po-schemas';
import { vendorFormSchema } from '@/lib/grid-defs/receiving/vendors';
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

async function createPo(code: string) {
  const vendor = await createVendor(
    w.db,
    w.ctx,
    auth.scope,
    vendorFormSchema.parse({
      clientId: w.clientId,
      displayName: `Vendor ${code}`,
      vendorName: `Vendor ${code} LLC`,
      useShipAsBilling: true,
      shipping: {
        name: 'Dock',
        line1: '1 Supply Way',
        line2: '',
        postalCode: '38118',
        city: 'Memphis',
        phone: '',
        country: 'US',
        state: 'TN',
      },
    }),
  );
  return await createPurchaseOrder(
    w.db,
    w.ctx,
    auth.scope,
    poCreateSchema.parse({
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      code,
      poType: 'Purchase Order',
      poDate: new Date().toISOString(),
      vendorId: vendor.id,
      lines: [{ productId: w.productId, packType: 'Each', orderedQuantity: 1, unitCost: 1 }],
    }),
  );
}

describe('PO auto code', () => {
  it('offers the next PO number and uses it up when a PO is saved with it', async () => {
    const first = await nextPurchaseOrderCode(w.db);
    expect(first).toMatch(/^PO\d{6}$/);
    // Asking again without saving offers the same number.
    expect(await nextPurchaseOrderCode(w.db)).toBe(first);
    await createPo(first as string);
    const second = await nextPurchaseOrderCode(w.db);
    expect(second).not.toBe(first);
    expect(Number(second?.slice(2))).toBe(Number(first?.slice(2)) + 1);
  });

  it('skips a number already used by a PO typed by hand', async () => {
    const value = Number(((await nextPurchaseOrderCode(w.db)) as string).slice(2));
    // A PO that holds the suggested number without going through the sequence (import, rename).
    await createPo('MANUAL-1');
    await w.db
      .update(schema.purchaseOrders)
      .set({ code: sequences.formatCode('PO', value, 6) })
      .where(eq(schema.purchaseOrders.code, 'MANUAL-1'));
    const next = await nextPurchaseOrderCode(w.db);
    expect(next).toBe(sequences.formatCode('PO', value + 1, 6));
  });

  it('offers no number when PO numbers are kept manual', async () => {
    await w.db
      .insert(schema.codeSequences)
      .values({ key: 'po', warehouseId: '*', prefix: 'PO', padding: 6, nextValue: 1, autoGenerate: false });
    expect(await nextPurchaseOrderCode(w.db)).toBeNull();
  });
});
