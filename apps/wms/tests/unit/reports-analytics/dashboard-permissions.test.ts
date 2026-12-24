/**
 * DYN-14: the live dashboard gives a viewer only the figures their role includes. Orders, tasks and
 * jobs exist in the warehouse in every case here; what changes is the viewer's permissions.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { createOrder } from '@/server/domain/orders';
import { getLiveDashboard, type LiveDashboard } from '@/server/repositories/dashboard-live';
import { DEEP_RESTRICTED_FIELDS, deepRedactFor } from '@/server/repositories/roles-redaction';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

const ORDERS = 'fulfillment.shipment_orders.view';
const TASKS = 'fulfillment.task_details.view';
const JOBS = 'fulfillment.job_management.view';

let w: World;
const viewer = (...permissions: string[]): AuthContext => {
  const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
  return {
    scope,
    viewScope: scope,
    permissions: new Set(permissions),
    restrictions: [],
    user: { id: w.userId },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
};
const load = (auth: AuthContext) =>
  getLiveDashboard(w.db, auth, { warehouseIds: [w.warehouseId], clientIds: [] }, new Date());

const orderFigures = (d: LiveDashboard) => ({
  open: d.unfulfilled.open.count,
  total: d.unfulfilled.total.count,
  backlog: d.backlogTotal.count,
  age: d.unfulfilledAge.length,
  breakdown: d.breakdown.flat().length,
  ranks: Object.values(d.ranks).flat().length,
  lines: d.progress.lines.total,
  ordersToday: d.progress.ordersToday.total,
});
const NO_ORDER_FIGURES = {
  open: 0,
  total: 0,
  backlog: 0,
  age: 0,
  breakdown: 0,
  ranks: 0,
  lines: 0,
  ordersToday: 0,
};

beforeEach(async () => {
  w = await createWorld();
  await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 2 }]));
  await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
  const job = (
    await w.db
      .insert(schema.jobs)
      .values({
        id: crypto.randomUUID(),
        code: 'J1',
        warehouseId: w.warehouseId,
        jobType: 'Picking',
        status: 'Pending',
      })
      .returning()
  )[0];
  expect(job).toBeDefined();
});
afterEach(() => w.close());

describe('live dashboard permissions', () => {
  it('gives a viewer with no grid permission no order, task or job figure', async () => {
    const d = await load(viewer('settings.users.view'));
    expect(d.access).toEqual({ orders: false, tasks: false, jobs: false });
    expect(orderFigures(d)).toEqual(NO_ORDER_FIGURES);
    expect(d.progress.tasks.total).toBe(0);
    expect(d.jobs).toEqual({ priority: [], status: [], type: [] });
  });

  it('gives a viewer with orders the order figures and still no jobs', async () => {
    const d = await load(viewer(ORDERS));
    expect(d.access).toEqual({ orders: true, tasks: false, jobs: false });
    expect(d.unfulfilled.open.count).toBe(2);
    expect(d.backlogTotal.count).toBe(2);
    expect(d.progress.lines.total).toBeGreaterThan(0);
    expect(d.jobs).toEqual({ priority: [], status: [], type: [] });
  });

  it('gives a viewer with jobs the jobs card and no order figure', async () => {
    const d = await load(viewer(JOBS));
    expect(d.access).toEqual({ orders: false, tasks: false, jobs: true });
    expect(d.jobs.status.length).toBeGreaterThan(0);
    expect(orderFigures(d)).toEqual(NO_ORDER_FIGURES);
  });

  it('gives a viewer with tasks alone no order figure', async () => {
    const d = await load(viewer(TASKS));
    expect(d.access).toEqual({ orders: false, tasks: true, jobs: false });
    expect(orderFigures(d)).toEqual(NO_ORDER_FIGURES);
  });

  it('holds no field a role restriction covers, so the page needs no redaction of its own', async () => {
    const d = await load(viewer(ORDERS, TASKS, JOBS));
    expect(d.unfulfilled.open.count).toBe(2);
    const restrictions = Object.keys(DEEP_RESTRICTED_FIELDS) as AuthContext['restrictions'];
    expect(deepRedactFor({ restrictions }, d)).toBe(d);
  });

  it('does not serve one viewer’s cached figures to the same person after their role changes', async () => {
    const sel = { warehouseIds: [w.warehouseId], clientIds: [] };
    const before = await getLiveDashboard(w.db, viewer(ORDERS), sel);
    expect(before.unfulfilled.open.count).toBe(2);
    const after = await getLiveDashboard(w.db, viewer(), sel);
    expect(after.access.orders).toBe(false);
    expect(after.unfulfilled.open.count).toBe(0);
  });
});
