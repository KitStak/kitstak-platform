/**
 * DYN-21: an operational workflow follows the person's permissions, the plan and the state of the
 * record, and the server refuses each one. The shipment order workflow (`POST /api/orders/bulk/:action`)
 * through the real route pipeline, one row per action:
 *
 *  - permission: holding every other order action still refuses this one (403);
 *  - plan: a view only plan refuses the step (402) for a person who holds the permission;
 *  - state: hold, release and cancel run only from a state that allows them, and say so per order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  clearEntitlementsCache,
  grantModule,
  setEntitlement,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import {
  ORDER_BULK_ACTIONS,
  ORDER_BULK_PERMISSIONS,
  ORDER_PERMISSIONS,
  type OrderBulkAction,
} from '@/lib/grid-defs/orders/shipment-orders';
import * as schema from '@/server/db/schema';
import { orderInput } from '../foundation/domain/fixtures';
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

const { ensurePlatformOrg } = await import('@/server/auth/credentials');
const orders = await import('@/app/api/orders/route');
const bulk = await import('@/app/api/orders/bulk/[action]/route');

const ROLE_ID = 'role-workflow-gates';
const ALL_KEYS = [...new Set(Object.values(ORDER_BULK_PERMISSIONS))];

async function hold(keys: readonly string[]): Promise<void> {
  const { db } = current();
  await db.delete(schema.rolePermissions);
  if (keys.length)
    await db
      .insert(schema.rolePermissions)
      .values(keys.map((permission) => ({ roleId: ROLE_ID, permission })));
}
const run = async (action: OrderBulkAction, body: Record<string, unknown>) =>
  await call(
    bulk.POST,
    req('POST', `/api/orders/bulk/${action}`, { cookie: await cookieFor(current().operatorId), body }),
    { action },
  );
async function newOrder(): Promise<string> {
  const w = current();
  const made = await call(
    orders.POST,
    req('POST', '/api/orders', {
      cookie: await cookieFor(w.userId),
      body: orderInput(w, [{ productId: w.productId, quantity: 1 }]),
    }),
  );
  expect(made.status).toBe(201);
  return (made.data as { id: string }).id;
}
const statusOf = async (id: string) =>
  (await current().db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)))[0].status;
type Outcome = { succeeded: string[]; failed: { id: string; code: string }[] };

beforeAll(async () => {
  const w = await openWorld();
  await w.db.insert(schema.roles).values({ id: ROLE_ID, key: 'workflow-gates', name: 'Workflow gates' });
  await w.db.insert(schema.userRoles).values({ userId: w.operatorId, roleId: ROLE_ID });
}, 180_000);
afterAll(() => {
  vi.unstubAllEnvs();
  clearEntitlementsCache();
  closeWorld();
  removeFilesRoot();
});

describe('shipment order workflow gates (DYN-21)', () => {
  it('refuses each step to a person who holds every other step', async () => {
    const id = await newOrder();
    for (const action of ORDER_BULK_ACTIONS) {
      const key = ORDER_BULK_PERMISSIONS[action];
      await hold([ORDER_PERMISSIONS.view, ...ALL_KEYS.filter((other) => other !== key)]);
      const refused = await run(action, { ids: [id] });
      expect(refused.status, `${action} without ${key}`).toBe(403);
      expect(refused.json.code).toBe('FORBIDDEN');
    }
    expect(await statusOf(id)).toBe('Open');
    await hold([ORDER_PERMISSIONS.view, ...ALL_KEYS]);
    expect((await run('ship' as OrderBulkAction, { ids: [id] })).status).toBe(404);
  }, 240_000);

  it('runs hold, release and cancel only from a state that allows them', async () => {
    await hold([ORDER_PERMISSIONS.view, ...ALL_KEYS]);
    const id = await newOrder();
    const step = async (action: OrderBulkAction, extra: Record<string, unknown> = {}) => {
      const done = await run(action, { ids: [id], ...extra });
      expect(done.status, action).toBe(200);
      return done.data as Outcome;
    };
    const refusedFor = (outcome: Outcome) => outcome.failed.map((row) => [row.id, row.code]);

    // Open: there is nothing to release.
    const early = await step('release');
    expect(early.succeeded).toEqual([]);
    expect(refusedFor(early)).toEqual([[id, 'INVALID_STATE']]);
    expect(await statusOf(id)).toBe('Open');

    expect((await step('hold')).succeeded).toEqual([id]);
    expect(await statusOf(id)).toBe('On Hold');
    const twice = await step('hold');
    expect(twice.succeeded).toEqual([]);
    expect(refusedFor(twice)).toEqual([[id, 'INVALID_STATE']]);

    expect((await step('release')).succeeded).toEqual([id]);
    expect(await statusOf(id)).toBe('Open');

    const [reason] = await current()
      .db.insert(schema.lookupValues)
      .values({
        type: 'so_cancel_reason',
        name: 'Customer request',
      } as typeof schema.lookupValues.$inferInsert)
      .returning();
    expect((await step('cancel', { reasonId: reason.id })).succeeded).toEqual([id]);
    expect(await statusOf(id)).toBe('Cancelled');
    // A cancelled order takes no further step.
    for (const action of ['cancel', 'hold', 'release'] as const) {
      const late = await step(action, { reasonId: reason.id });
      expect(late.succeeded, `${action} after cancel`).toEqual([]);
      expect(late.failed.map((row) => row.id)).toEqual([id]);
    }
    expect(await statusOf(id)).toBe('Cancelled');
  }, 240_000);

  it('refuses every step on a view only plan and opens again when the plan is paid', async () => {
    await hold([ORDER_PERMISSIONS.view, ...ALL_KEYS]);
    const id = await newOrder();
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    const db = current().db as unknown as EntitlementsDb;
    const orgId = await ensurePlatformOrg(current().db);
    await setEntitlement(db, {
      orgId,
      module: 'wms',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
    for (const action of ORDER_BULK_ACTIONS) {
      const refused = await run(action, { ids: [id] });
      expect(refused.status, `${action} on a view only plan`).toBe(402);
      expect(refused.json.code).toBe('PLAN_READ_ONLY');
    }
    expect(await statusOf(id)).toBe('Open');

    await grantModule(db, orgId, 'wms');
    clearEntitlementsCache();
    const held = await run('hold', { ids: [id] });
    expect(held.status).toBe(200);
    expect((held.data as Outcome).succeeded).toEqual([id]);
  }, 240_000);
});
