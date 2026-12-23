/**
 * DYN-18: a data table follows the person's permission and data scope, on the server. The shipment
 * orders table (`GET /api/orders`) through the real route pipeline: no view permission, no rows
 * (403); with it, only the rows of the customers the person is assigned to, while an admin sees
 * every row. The column side (restricted fields come back empty) is in
 * `foundation-f3/core-field-api.test.ts` and `foundation-f3/define-route.test.ts`; the plan side
 * for list routes is in `reports-analytics/report-gates.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ORDER_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import * as schema from '@/server/db/schema';
import { orderInput } from '../foundation/domain/fixtures';
import {
  asArray,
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

const orders = await import('@/app/api/orders/route');
const ROLE_ID = 'role-table-gates';

beforeAll(async () => {
  const w = await openWorld();
  await w.db.insert(schema.roles).values({ id: ROLE_ID, key: 'table-gates', name: 'Table gates' });
  await w.db.insert(schema.userRoles).values({ userId: w.operatorId, roleId: ROLE_ID });
}, 180_000);
afterAll(() => {
  closeWorld();
  removeFilesRoot();
});

describe('shipment orders table gates (DYN-18)', () => {
  it('shows no rows without the view permission and only the assigned customer rows with it', async () => {
    const w = current();
    const admin = await cookieFor(w.userId);
    // A product of the customer the operator is not assigned to (BETA in the fixture).
    const [theirProduct] = await w.db
      .insert(schema.products)
      .values({
        clientId: w.otherClientId,
        sku: 'BETA-01',
        barcode: 'BETA-01',
        name: 'BETA-01',
        category: 'General',
        weightOz: 8,
        lengthIn: 4,
        widthIn: 4,
        heightIn: 2,
        price: 10,
        status: 'Active',
      })
      .returning();
    const make = async (clientId: string, productId: string) => {
      const body = orderInput(w, [{ productId, quantity: 1 }], { clientId });
      const made = await call(orders.POST, req('POST', '/api/orders', { cookie: admin, body }));
      expect(made.status).toBe(201);
      return (made.data as { id: string }).id;
    };
    const mine = await make(w.clientId, w.productId);
    const theirs = await make(w.otherClientId, theirProduct.id);
    const list = async (cookie: string) =>
      await call(orders.GET, req('GET', '/api/orders?view=backlog', { cookie }));
    const operator = await cookieFor(w.operatorId);

    const refused = await list(operator);
    expect(refused.status).toBe(403);
    expect(refused.data).toBeUndefined();

    await w.db.insert(schema.rolePermissions).values({ roleId: ROLE_ID, permission: ORDER_PERMISSIONS.view });
    const scoped = await list(operator);
    expect(scoped.status).toBe(200);
    const seen = asArray(scoped.data).map((row) => row.id);
    expect(seen).toContain(mine);
    expect(seen).not.toContain(theirs);
    expect(scoped.json.meta).toMatchObject({ total: 1 });

    const all = asArray((await list(admin)).data).map((row) => row.id);
    expect(all).toEqual(expect.arrayContaining([mine, theirs]));
  }, 240_000);
});
