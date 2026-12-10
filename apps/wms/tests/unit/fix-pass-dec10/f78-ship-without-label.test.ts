/**
 * Fix list F-78 (WMS, shipping and packing): packing without a label led nowhere.
 *
 * An order packed without a label showed Ready to Ship, but Ship failed with "no active shipping
 * label" and no way forward. A shipment plan refused the same orders, so a B2B truck load could not
 * ship on its Manifest/BOL alone.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import type { Scope } from '@/server/auth/scope';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel, shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { verifyDatabase } from '@/server/db/seed/verify';
import { getOrderDetail } from '@/server/repositories/orders';
import { completePacking, completePackingSchema, packContext } from '@/server/repositories/packing';
import type { OutboundMail } from '@/server/repositories/company-mail';
import { notifyShipped } from '@/server/repositories/shipment-mail';
import { voidShipments } from '@/server/repositories/shipping';
import { createPlan, shipPlans } from '@/server/repositories/shipment-plans';
import { listPlans } from '@/server/repositories/shipment-plans-lists';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { PICKUP_CARRIER, PICKUP_SERVICE } from '@/lib/customer-pickup';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let auth: AuthContext;
let scope: Scope;
const previousFilesDir = process.env.KITSTAK_FILES_DIR;

beforeEach(async () => {
  w = await createWorld();
  process.env.KITSTAK_FILES_DIR = w.filesRoot;
  scope = { warehouseIds: [w.warehouseId], clientIds: 'all' } as unknown as Scope;
  auth = {
    scope,
    viewScope: scope,
    permissions: new Set<string>(),
    restrictions: [],
    user: { id: w.userId },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
}, 60_000);
afterEach(async () => {
  await w.close();
  process.env.KITSTAK_FILES_DIR = previousFilesDir;
});

const pkg = { weightOz: 20, length: 10, width: 8, height: 4 };

/** Allocated and picked; packing still to do (`pack: true` packs it through the domain, no label). */
async function pickedOrder(extra: Record<string, unknown> = {}, pack = true): Promise<string> {
  await ledger.add(w.db, w.ctx, {
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    productId: w.productId,
    locationId: w.loc.storageA,
    qty: 3,
  });
  const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }], extra));
  await allocateOrders(w.db, w.ctx, { orderIds: [o.id], warehouseId: w.warehouseId });
  const {
    jobIds: [jobId],
  } = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: w.jobTypeId });
  const tasks = await w.db
    .select()
    .from(schema.tasks)
    .where(eq(schema.tasks.jobId, jobId ?? ''));
  const run = async (type: string, loc: string) =>
    await execute(w.db, w.ctx, {
      taskIds: tasks.filter((t) => t.taskType === type).map((t) => t.id),
      targetLocationId: loc,
    });
  await run('Picking', w.loc.pick);
  if (pack) await run('Packing', w.loc.pack);
  return o.id;
}

const orderRow = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0]!;

const label = (orderId: string) =>
  createLabel(
    w.db,
    w.ctx,
    {
      orderId,
      carrierConnectionId: w.carrierConnectionId,
      carrierServiceId: w.serviceIds.ground,
      packages: [pkg],
    },
    { files: w.files },
  );

const plan = (orderIds: string[]) =>
  createPlan(w.db, auth, w.ctx, {
    code: 'KS-F78-1',
    warehouseId: w.warehouseId,
    clientId: null,
    carrierConnectionId: null,
    truckPlateNumber: 'KS 7801',
    loadingGateLocationId: w.loc.ship,
    status: 'Open' as const,
    plannedShipmentAt: new Date().toISOString(),
    actualShipmentAt: null,
    loadingStartedAt: null,
    loadingCompletedAt: null,
    truckDepartedAt: null,
    expectedTotalVolume: 0,
    expectedTotalWeight: 0,
    preventLpnEditDuringLoading: false,
    note: null,
    customerId: null,
    customerAddressId: null,
    retailerId: null,
    customFields: {},
    orderIds,
  });

const shippedWithoutLabel = async () =>
  (await verifyDatabase(w.db)).issues.filter((i) => i.check === 'shipped_without_label');

describe('F-78: a shipment plan ships its orders on the Manifest/BOL, parcel label or not', () => {
  it('ships a plan whose orders were packed without a label', async () => {
    const a = await pickedOrder();
    const b = await pickedOrder();
    const p = await plan([a, b]);
    expect((await listPlans(w.db, auth, EMPTY_GRID_QUERY)).rows[0]?.shipBlockedReason).toBeNull();
    const res = await shipPlans(w.db, auth, w.ctx, [p.id]);
    expect(res.failed).toEqual([]);
    expect(res.outcomes[0]?.planStatus).toBe('Shipped');
    expect((await orderRow(a)).status).toBe('Shipped');
    expect((await orderRow(b)).status).toBe('Shipped');
    expect(await shippedWithoutLabel()).toEqual([]);
  });

  it('ships a mixed load: labelled parcels keep their label, the rest ship on the BOL', async () => {
    const labelled = await pickedOrder();
    const voided = await pickedOrder();
    const bare = await pickedOrder();
    await label(labelled);
    const v = await label(voided);
    await voidShipments(w.db, auth, w.ctx, [v.shipments[0]?.id as string]);
    const p = await plan([labelled, voided, bare]);
    const outcome = (await shipPlans(w.db, auth, w.ctx, [p.id])).outcomes[0];
    expect(outcome?.failed).toEqual([]);
    expect(outcome?.shipped).toHaveLength(3);
    const stamped = await w.db.select().from(schema.shipments).where(eq(schema.shipments.orderId, labelled));
    expect(stamped.every((s) => Boolean(s.actualShipmentAt))).toBe(true);
    expect(await shippedWithoutLabel()).toEqual([]);
  });

  it('db:verify still flags an order that shipped without a label before its plan shipped', async () => {
    const onBol = await pickedOrder();
    const early = await pickedOrder();
    const p = await plan([onBol, early]);
    // `early` ships on its own first, with a parcel label; then the label is lost (bad data that
    // db:verify is there to catch). The plan shipping later must not hide it.
    await label(early);
    expect((await shipOrders(w.db, w.ctx, { orderIds: [early] })).succeeded).toEqual([early]);
    await w.db
      .update(schema.shipments)
      .set({ labelStatus: 'Voided' })
      .where(eq(schema.shipments.orderId, early));
    const outcome = (await shipPlans(w.db, auth, w.ctx, [p.id])).outcomes[0];
    expect(outcome?.failed).toEqual([]);
    expect(outcome?.shipped).toHaveLength(2);
    expect((await shippedWithoutLabel()).map((i) => i.id)).toEqual([early]);
  });
});

describe('F-78: an order shipped on the BOL with no parcel label still gets its shipment email', () => {
  const mailLog = async (orderId: string) =>
    await w.db
      .select()
      .from(schema.changeLog)
      .where(and(eq(schema.changeLog.entityId, orderId), eq(schema.changeLog.field, 'shipmentMail')));

  it('ships a plan and records the email outcome in the order history', async () => {
    const env = process.env.EMAIL_CUSTOMER_SENDS;
    delete process.env.EMAIL_CUSTOMER_SENDS;
    try {
      const id = await pickedOrder();
      const p = await plan([id]);
      expect((await shipPlans(w.db, auth, w.ctx, [p.id])).failed).toEqual([]);
      const rows = await mailLog(id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.toValue).toBe('Held');
      expect(rows[0]?.message).toMatch(/Manifest\/BOL\): Held · Customer email is turned off on this server/);
    } finally {
      if (env === undefined) delete process.env.EMAIL_CUSTOMER_SENDS;
      else process.env.EMAIL_CUSTOMER_SENDS = env;
    }
  });

  it('sends the email without tracking, and only for the plan ship', async () => {
    const id = await pickedOrder();
    await w.db
      .update(schema.shipmentOrders)
      .set({ status: 'Shipped' })
      .where(eq(schema.shipmentOrders.id, id));
    const sent: OutboundMail[] = [];
    const send = vi.fn(async (_db: unknown, mail: OutboundMail) => {
      sent.push(mail);
      return { transport: 'resend' as const, delivered: true };
    });
    // Without the plan's BOL there is no package to email about, as before.
    expect(await notifyShipped(w.db, [id], { send })).toEqual([]);
    const out = await notifyShipped(w.db, [id], { send, billOfLading: w.ctx });
    expect(out).toEqual([{ orderId: id, status: 'Sent', note: null }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toMatch(/has shipped$/);
    expect(sent[0]?.text).toContain('It ships by freight, so it has no parcel tracking number.');
    expect(sent[0]?.text).not.toMatch(/Tracking can take/);
    expect((await mailLog(id)).map((r) => r.toValue)).toEqual(['Sent']);
  });
});

describe('F-78: a parcel order packed without a label gets a way forward', () => {
  it('Ship refuses it and says how to ship it', async () => {
    const id = await pickedOrder();
    const res = await shipOrders(w.db, w.ctx, { orderIds: [id] });
    expect(res.failed[0]?.message).toMatch(
      /has no active shipping label\. Create a label from the order before you ship it, or add it to a shipment plan/,
    );
    expect((await orderRow(id)).status).toBe('Ready to Ship');
  });

  it('the order page disables Ship with the same reason until it has a label', async () => {
    const id = await pickedOrder();
    const before = await getOrderDetail(w.db, auth, id);
    expect(before?.actions.ship).toMatch(/Create a label from the order/);
    await label(id);
    expect((await getOrderDetail(w.db, auth, id))?.actions.ship).toBeNull();
    const pickup = await pickedOrder({ carrier: PICKUP_CARRIER, shippingService: PICKUP_SERVICE });
    expect((await getOrderDetail(w.db, auth, pickup))?.actions.ship).toBeNull();
  });

  it('the packing station warns when it packs a parcel order without a label', async () => {
    const id = await pickedOrder({}, false);
    const c = await packContext(w.db, scope, id);
    expect(c.order.shipsWithoutLabel).toBe(false);
    const res = await completePacking(
      w.db,
      { ...w.ctx, scope },
      completePackingSchema.parse({
        orderId: id,
        stationId: w.loc.pack,
        withLabel: false,
        packages: [{ ...pkg, items: [{ orderLineId: c.lines[0]?.orderLineId as string, qty: 1 }] }],
      }),
    );
    expect(res.status).toBe('Ready to Ship');
    expect(res.warnings.join(' ')).toMatch(/Ready to Ship without a label\. Create a label from the order/);
  });

  it('an order type that allows shipment without label ships and keeps db:verify green', async () => {
    const type = (
      await w.db
        .insert(schema.lookupValues)
        .values({ type: 'so_type', name: 'B2B Freight', meta: { flags: { allowShipWithoutLabel: true } } })
        .returning()
    )[0]!;
    const id = await pickedOrder({ orderTypeId: type.id });
    expect((await getOrderDetail(w.db, auth, id))?.actions.ship).toBeNull();
    expect((await shipOrders(w.db, w.ctx, { orderIds: [id] })).succeeded).toEqual([id]);
    expect(await shippedWithoutLabel()).toEqual([]);
  });
});
