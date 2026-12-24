/**
 * DB-05: a carrier call takes time. What was read before it is read again under the write lock, and the call
 * log says what the carrier did even when our own rows fail. Packing an order checks and writes in one go.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import type { Scope } from '@/server/auth/scope';
import { ledger } from '@/server/domain';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { createOrder } from '@/server/domain/orders';
import { createLabel, createReturnLabel, shipOrders, voidLabel } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { completePacking, completePackingSchema, packContext } from '@/server/repositories/packing';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

/** Runs once, after the carrier answered and before our rows are written. */
const during = vi.hoisted(() => ({ next: null as null | (() => Promise<unknown>), calls: 0 }));
vi.mock('@/server/domain/shipping/common', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/domain/shipping/common')>();
  const meanwhile = async <T>(answer: Promise<T>): Promise<T> => {
    const value = await answer;
    const run = during.next;
    during.next = null;
    if (run) await run();
    return value;
  };
  return {
    ...actual,
    loadCarrier: (async (...args) => {
      const found = await actual.loadCarrier(...args);
      const adapter = Object.create(found.adapter) as typeof found.adapter;
      // The sandbox makes a number from the attempt, a real carrier never gives two labels the same one.
      adapter.createLabel = (request) =>
        meanwhile(found.adapter.createLabel({ ...request, attempt: (during.calls += 1) }));
      adapter.voidLabel = (request) => meanwhile(found.adapter.voidLabel(request));
      return { ...found, adapter };
    }) as typeof actual.loadCarrier,
  };
});

let w: World;
const previousFilesDir = process.env.KITSTAK_FILES_DIR;
beforeEach(async () => {
  during.next = null;
  w = await createWorld();
  process.env.KITSTAK_FILES_DIR = w.filesRoot;
});
afterEach(async () => {
  await w.close();
  process.env.KITSTAK_FILES_DIR = previousFilesDir;
});

const pkg = { weightOz: 20, length: 10, width: 8, height: 4 };
const order = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)))[0]!;
const shipments = async (orderId: string) =>
  await w.db.select().from(schema.shipments).where(eq(schema.shipments.orderId, orderId));
const calls = async (step: 'LabelGeneration' | 'VoidLabel') =>
  (await w.db.select().from(schema.carrierCallLogs)).filter((row) => row.step === step);

async function pickedOrder(): Promise<{ id: string; packTasks: string[] }> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 5,
  });
  const { id } = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 2 }]));
  await allocateOrders(w.db, w.ctx, { orderIds: [id], warehouseId: w.warehouseId });
  const { jobIds } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [id], jobTypeId: w.jobTypeId });
  const tasks = await w.db.select().from(schema.tasks).where(eq(schema.tasks.jobId, jobIds[0]!));
  const of = (type: string) => tasks.filter((task) => task.taskType === type).map((task) => task.id);
  await execute(w.db, w.ctx, { taskIds: of('Picking'), targetLocationId: w.loc.pick });
  return { id, packTasks: of('Packing') };
}
async function packedOrder(): Promise<string> {
  const { id, packTasks } = await pickedOrder();
  await execute(w.db, w.ctx, { taskIds: packTasks, targetLocationId: w.loc.pack });
  return id;
}
const buy = (orderId: string, files: World['files'] = w.files) =>
  createLabel(
    w.db,
    w.ctx,
    {
      orderId,
      carrierConnectionId: w.carrierConnectionId,
      carrierServiceId: w.serviceIds.ground,
      packages: [pkg],
    },
    { files },
  );
const buyReturn = (orderId: string) =>
  createReturnLabel(
    w.db,
    w.ctx,
    {
      orderId,
      carrierConnectionId: w.carrierConnectionId,
      carrierServiceId: w.serviceIds.priority,
      package: pkg,
    },
    { files: w.files },
  );
async function shippedOrder(): Promise<string> {
  const id = await packedOrder();
  await buy(id);
  expect((await shipOrders(w.db, w.ctx, { orderIds: [id] })).succeeded).toEqual([id]);
  return id;
}

describe('writes around a carrier call (DB-05)', () => {
  it('keeps a return label another person added during the call', async () => {
    const id = await shippedOrder();
    let second = '';
    during.next = async () => {
      second = (await buyReturn(id)).trackingNumber;
    };
    const first = await buyReturn(id);
    expect((await order(id)).returnTrackingNumbers).toEqual([second, first.trackingNumber]);

    let third = '';
    during.next = async () => {
      third = (await buyReturn(id)).trackingNumber;
    };
    await voidLabel(w.db, w.ctx, { shipmentId: first.shipment.id });
    expect((await order(id)).returnTrackingNumbers).toEqual([second, third]);
  });

  it('refuses a void when the label was voided during the call, and leaves the new label alone', async () => {
    const id = await packedOrder();
    const old = (await buy(id)).shipments[0]!;
    let replacement = '';
    during.next = async () => {
      await voidLabel(w.db, w.ctx, { shipmentId: old.id });
      replacement = (await buy(id)).masterTrackingNumber;
    };
    await expect(voidLabel(w.db, w.ctx, { shipmentId: old.id })).rejects.toThrow(/already voided/);
    expect(await order(id)).toMatchObject({ trackingNumber: replacement, trackingNumbers: [replacement] });
    expect((await order(id)).totalShippingCost).toBeGreaterThan(0);
  });

  it('still names a bought label in the call log when our rows fail', async () => {
    const id = await packedOrder();
    const broken = Object.create(w.files) as World['files'];
    broken.store = () => Promise.reject(new Error('injected file failure'));
    await expect(buy(id, broken)).rejects.toThrow(/injected file failure/);
    expect(await shipments(id)).toEqual([]);
    expect(await calls('LabelGeneration')).toEqual([
      expect.objectContaining({
        orderId: id,
        status: 'Success',
        shipmentId: null,
        trackingNumber: expect.stringMatching(/\w+/),
      }),
    ]);
  });

  it('still says the carrier voided a label when our rows fail', async () => {
    const id = await packedOrder();
    const label = (await buy(id)).shipments[0]!;
    await expect(
      voidLabel(w.db, w.ctx, { shipmentId: label.id }, () => Promise.reject(new Error('injected failure'))),
    ).rejects.toThrow(/injected failure/);
    expect((await shipments(id)).map((row) => row.labelStatus)).toEqual(['Active']);
    expect(await calls('VoidLabel')).toEqual([
      expect.objectContaining({ shipmentId: label.id, status: 'Success' }),
    ]);
  });

  it('links the log to the shipment when all goes well, one row per label', async () => {
    const id = await packedOrder();
    const label = (await buy(id)).shipments[0]!;
    expect((await calls('LabelGeneration')).map((row) => [row.shipmentId, row.trackingNumber])).toEqual([
      [label.id, label.trackingNumber],
    ]);
  });
});

describe('packing an order twice at once (DB-05)', () => {
  it('packs it once and refuses the other', async () => {
    const { id } = await pickedOrder();
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' } as unknown as Scope;
    const ctx = { ...w.ctx, scope };
    const context = await packContext(w.db, scope, id);
    const body = completePackingSchema.parse({
      orderId: id,
      stationId: w.loc.pack,
      withLabel: false,
      packages: [
        {
          ...pkg,
          items: context.lines.map((line) => ({ orderLineId: line.orderLineId, qty: line.toPack })),
        },
      ],
    });
    const results = await Promise.allSettled([
      completePacking(w.db, ctx, body),
      completePacking(w.db, ctx, body),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(
      /can't be packed/,
    );
    const packed = await w.db
      .select()
      .from(schema.inventoryTransactions)
      .where(
        and(eq(schema.inventoryTransactions.orderId, id), eq(schema.inventoryTransactions.type, 'Packing')),
      );
    expect(packed).toHaveLength(1);
    expect(await ledger.reconcileLedger(w.db)).toEqual([]);
  });
});
