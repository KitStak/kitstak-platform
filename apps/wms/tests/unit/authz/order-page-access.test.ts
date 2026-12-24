/**
 * F-228, DYN-19: the order page reads the order on the server, so it uses the same checks as
 * `GET /api/orders/[id]`: the view right first, then the fields the role may not see are emptied.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rolePermissions, roles, shipmentOrders, userRoles, users, userWarehouses } from '@/server/db/schema';
import type { SessionUser } from '@/server/auth/session';
import { createOrder } from '@/server/domain/orders';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const request = vi.hoisted(() => ({ user: null as unknown, db: null as unknown }));
vi.mock('@/server/auth/session', async (original) => ({
  ...(await original<typeof import('@/server/auth/session')>()),
  getSessionUser: async () => request.user,
}));
vi.mock('@/server/api/db', async (original) => ({
  ...(await original<typeof import('@/server/api/db')>()),
  getAppDb: async () => request.db,
}));
const read = vi.hoisted(() => vi.fn());
vi.mock('@/server/repositories/orders', async (original) => {
  const orders = await original<typeof import('@/server/repositories/orders')>();
  read.mockImplementation(orders.getOrderDetail);
  return { ...orders, getOrderDetail: read };
});
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/components/orders/detail/order-detail-page', () => ({ OrderDetailPage: () => null }));

const { default: Page } = await import('@/app/(app)/orders/[id]/page');

const CUSTOMER = 'Private Recipient';
let w: World;
let orderId: string;

beforeEach(async () => {
  read.mockClear();
  w = await createWorld();
  const order = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
  orderId = order.id;
  await w.db
    .update(shipmentOrders)
    .set({ customerName: CUSTOMER, totalShippingCost: 4321 })
    .where(eq(shipmentOrders.id, orderId));
  // A warehouse worker who reaches this warehouse and every client: only the right decides below.
  await w.db.update(users).set({ role: 'operator', allClients: true }).where(eq(users.id, w.userId));
  await w.db
    .insert(userWarehouses)
    .values({ userId: w.userId, warehouseId: w.warehouseId })
    .onConflictDoNothing();
  request.db = w.db;
  await signIn();
}, 60_000);
afterEach(() => w.close());

async function signIn() {
  const [user] = await w.db.select().from(users).where(eq(users.id, w.userId));
  request.user = { ...user, orgId: randomUUID() } as unknown as SessionUser;
}

/** Gives the person one custom role with these rights and field restrictions. */
async function hold(permissions: string[], restrictions: 'carrier_cost'[] = []) {
  await w.db.insert(roles).values({ id: 'role-page', key: 'page', name: 'Page', restrictions });
  await w.db
    .insert(rolePermissions)
    .values(permissions.map((permission) => ({ roleId: 'role-page', permission })));
  await w.db.insert(userRoles).values({ userId: w.userId, roleId: 'role-page' });
}

/** What the page hands to the browser. */
const open = async () => JSON.stringify(await Page({ params: Promise.resolve({ id: orderId }) }));

describe('the order page', () => {
  it('sends a person without the view right to the no access page and reads nothing', async () => {
    await hold(['inventory.count_plans.view']);
    await expect(open()).rejects.toThrow(
      `redirect /forbidden?from=${encodeURIComponent(`/orders/${orderId}`)}`,
    );
    expect(read).not.toHaveBeenCalled();
  });

  it('shows the order to a person who may view orders', async () => {
    await hold(['fulfillment.shipment_orders.view']);
    const sent = await open();
    expect(sent).toContain(CUSTOMER);
    expect(sent).toContain('4321');
  });

  it('empties the restricted fields of the role', async () => {
    await hold(['fulfillment.shipment_orders.view'], ['carrier_cost']);
    const sent = await open();
    expect(sent).toContain(CUSTOMER);
    expect(sent).not.toContain('4321');
  });

  it('gives an admin the order as it was read', async () => {
    await w.db.update(users).set({ role: 'admin' }).where(eq(users.id, w.userId));
    await signIn();
    const page = await Page({ params: Promise.resolve({ id: orderId }) });
    expect(read).toHaveBeenCalledTimes(1);
    expect(page.props.initial).toBe(await read.mock.results[0]!.value);
    expect(JSON.stringify(page.props.initial)).toContain(orderId);
  });
});
