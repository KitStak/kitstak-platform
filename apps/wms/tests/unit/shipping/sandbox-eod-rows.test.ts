/**
 * F-61 follow-up: End of Day manifest rows say when the carrier account is the KitStak Sandbox, so
 * the grid can mark them with the same "Test label" tag as Carrier shipment details.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel } from '@/server/domain/shipping';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { closeManifests, listEndOfDay } from '@/server/repositories/end-of-day';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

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
}, 60_000);
afterEach(() => w.close());

async function sandboxLabel(): Promise<void> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 1,
  });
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
}

const eodRows = async () => (await listEndOfDay(w.db, auth, { ...EMPTY_GRID_QUERY, pageSize: 100 })).rows;

describe('End of Day rows and the sandbox carrier (F-61)', () => {
  it('marks an open manifest of the sandbox account', async () => {
    await sandboxLabel();
    const rows = await eodRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isPending: false, status: 'Open', isSandbox: true });
  });

  it('marks a pending manifest of the sandbox account', async () => {
    await sandboxLabel();
    // A label on no manifest yet is shown as a pending row computed from the label.
    await w.db.update(schema.shipments).set({ endOfDayManifestId: null });
    await w.db.delete(schema.endOfDayManifests);
    const rows = await eodRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isPending: true, isSandbox: true });
  });

  it('marks a closed manifest of the sandbox account', async () => {
    await sandboxLabel();
    const [open] = await eodRows();
    await closeManifests(w.db, auth, w.ctx, [open?.id ?? ''], w.files);
    const rows = await eodRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isPending: false, status: 'Closed', isSandbox: true });
  });

  it('does not mark a manifest of a real carrier account', async () => {
    await sandboxLabel();
    const [open] = await eodRows();
    await closeManifests(w.db, auth, w.ctx, [open?.id ?? ''], w.files);
    await sandboxLabel();
    await w.db
      .update(schema.carrierConnections)
      .set({ provider: 'ups' })
      .where(eq(schema.carrierConnections.id, w.carrierConnectionId));
    const rows = await eodRows();
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) expect(r.isSandbox).toBe(false);
  });
});
