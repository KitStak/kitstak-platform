/**
 * Fix list F-79 (WMS, shipping and packing): packing could be skipped from the task screen.
 *
 * Task Details > Execute on a packing task moved the order to Ready to Ship with no box, size or
 * weight. Packing tasks are now refused there (and on the ops task API); the packing station packs.
 */
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { packingTaskMessage } from '@/server/repositories/tasks';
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

const actionsRoute = await import('@/app/api/tasks/actions/route');
const opsExecuteRoute = await import('@/app/api/ops/tasks/execute/route');

beforeEach(async () => {
  await openWorld();
});
afterEach(() => closeWorld());
afterAll(() => removeFilesRoot());

const post = async (route: { POST: Parameters<typeof call>[0] }, url: string, body: unknown) =>
  call(route.POST, req('POST', url, { cookie: await cookieFor(current().userId), body }));

/** An allocated order with a job: returns its picking and packing task ids. */
async function orderWithJob(): Promise<{ orderId: string; picking: string[]; packing: string[] }> {
  const w = current();
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 5,
  });
  const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 2 }]));
  await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
  const tasks = await w.db
    .select()
    .from(schema.tasks)
    .where(eq(schema.tasks.jobId, jobId ?? ''));
  return {
    orderId: o.id,
    picking: tasks.filter((t) => t.taskType === 'Picking').map((t) => t.id),
    packing: tasks.filter((t) => t.taskType === 'Packing').map((t) => t.id),
  };
}

const status = async (id: string) =>
  (
    await current().db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1)
  )[0]?.status;

describe('F-79: the task screen does not complete packing', () => {
  it('names the tasks and sends the user to the packing station', () => {
    expect(packingTaskMessage([12], ['SO1'])).toBe(
      "Packing can't be completed from the task screen (Task 12). Pack order SO1 at the packing station, which records each box with its size and weight.",
    );
    expect(packingTaskMessage([12, 13], ['SO1', 'SO2'])).toMatch(
      /\(Tasks 12, 13\)\. Pack orders SO1, SO2 at/,
    );
  });

  it('Task Details Execute refuses a packing task; the order is not Ready to Ship', async () => {
    const { orderId, picking, packing } = await orderWithJob();
    const w = current();
    const picked = await post(actionsRoute, '/api/tasks/actions', {
      action: 'execute',
      ids: picking,
      targetLocationId: w.loc.pick,
    });
    expect(picked.status).toBe(200);
    expect(packing.length).toBeGreaterThan(0);
    const packed = await post(actionsRoute, '/api/tasks/actions', {
      action: 'execute',
      ids: packing,
      targetLocationId: w.loc.pack,
    });
    expect(packed.status).toBe(409);
    expect(packed.json.code).toBe('INVALID_STATE');
    expect(packed.json.error).toMatchObject({
      message: expect.stringMatching(/Pack order SO\S+ at the packing station/),
    });
    expect(await status(orderId)).not.toBe('Ready to Ship');
    const pending = await w.db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.id, packing[0] ?? ''));
    expect(pending[0]?.status).toBe('Pending');
  });

  it('the ops task API refuses a packing task too', async () => {
    const { orderId, picking, packing } = await orderWithJob();
    const w = current();
    expect(
      (
        await post(opsExecuteRoute, '/api/ops/tasks/execute', {
          taskIds: picking,
          targetLocationId: w.loc.pick,
        })
      ).status,
    ).toBe(200);
    const packed = await post(opsExecuteRoute, '/api/ops/tasks/execute', {
      taskIds: packing,
      targetLocationId: w.loc.pack,
    });
    expect(packed.status).toBe(409);
    expect(await status(orderId)).not.toBe('Ready to Ship');
  });
});
