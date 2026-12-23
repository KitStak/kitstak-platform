/**
 * `shipment.confirmed.v1` (EVT-06): Ship writes the event in the transaction that ships the order,
 * for the destinations the organization has, and a ship that rolls back leaves none.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { warehouseOrgId } from '@/server/auth/credentials';
import { allocateOrders } from '@/server/domain/allocation';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { createLabel, shipOrders } from '@/server/domain/shipping';
import { execute } from '@/server/domain/tasks';
import { dropEventOutbox, setupEventOutbox } from '../ledger/event-outbox';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

interface Sent {
  consumer: string;
  source: string;
  entity_id: string;
  body: {
    tenantId: string;
    actorId: string | null;
    entityVersion: number;
    payload: Record<string, unknown>;
  };
}

describe('Ship publishes shipment.confirmed.v1', () => {
  let w: World;
  let orgId: string;
  let moduleCheck: string | undefined;

  const sent = async () =>
    (
      await w.t.pg.query<Sent>(
        `select d.consumer, e.source, e.entity_id, e.body
           from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
          where e.kind='shipment.confirmed.v1' order by e.sequence_no`,
      )
    ).rows;
  const entitle = (module: string, revoked = false) =>
    w.t.pg.query(
      `insert into core.entitlements(id,org_id,module,status,source,revoked_at)
       values(gen_random_uuid(),$1,$2,'active','manual',${revoked ? 'now()' : 'null'})`,
      [orgId, module],
    );

  beforeEach(async () => {
    w = await createWorld();
    await setupEventOutbox(w.t.pg);
    orgId = await warehouseOrgId(w.db);
    // The pooled test database keeps an older module list on core.entitlements.
    moduleCheck = (
      await w.t.pg.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'entitlements_module_check'`,
      )
    ).rows[0]?.def;
    if (moduleCheck)
      await w.t.pg.exec('alter table core.entitlements drop constraint entitlements_module_check');
  }, 60_000);
  afterEach(async () => {
    await w.t.pg.query('delete from core.entitlements where org_id=$1', [orgId]);
    if (moduleCheck)
      await w.t.pg.exec(
        `alter table core.entitlements add constraint entitlements_module_check ${moduleCheck}`,
      );
    await dropEventOutbox(w.t.pg);
    await w.close();
  });

  /** Picked and packed, with a carrier label unless asked not to. */
  async function packedOrder(withLabel = true): Promise<string> {
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 3,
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
    for (const [type, loc] of [
      ['Picking', w.loc.pick],
      ['Packing', w.loc.pack],
    ] as const)
      await execute(w.db, w.ctx, {
        taskIds: tasks.filter((t) => t.taskType === type).map((t) => t.id),
        targetLocationId: loc,
      });
    if (withLabel)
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
    return o.id;
  }
  const order = async (id: string) =>
    (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0]!;

  it('one event per shipped order, only for the apps the organization has', async () => {
    await entitle('pulse');
    await entitle('crm');
    await entitle('ledger');
    const id = await packedOrder();
    const result = await shipOrders(w.db, w.ctx, { orderIds: [id], shipDate: '2026-12-22T15:00:00.000Z' });
    expect(result.failed).toEqual([]);
    const row = await order(id);
    const labels = await w.db.select().from(schema.shipments).where(eq(schema.shipments.orderId, id));
    const events = await sent();
    // CRM and Ledger are contract consumers with no live route yet.
    expect(events.map((e) => e.consumer)).toEqual(['pulse']);
    expect(events[0]).toMatchObject({ source: 'wms', entity_id: id });
    expect(events[0]!.body).toMatchObject({
      tenantId: orgId,
      entityVersion: row.version,
      payload: {
        shipmentOrderId: id,
        customerId: w.clientId,
        shippedAt: '2026-12-22T15:00:00.000Z',
        units: 2,
        carrier: labels[0]!.carrierCode,
        tracking: labels[0]!.trackingNumber,
        labelCostCents: String(Math.round((labels[0]!.shippingCost + labels[0]!.otherCost) * 100)),
        currency: 'USD',
      },
    });
  });

  it('an organization without the consumer gets no event, and the order still ships', async () => {
    await entitle('pulse', true);
    const id = await packedOrder();
    expect((await shipOrders(w.db, w.ctx, { orderIds: [id] })).failed).toEqual([]);
    expect((await order(id)).status).toBe('Shipped');
    expect(await sent()).toEqual([]);
  });

  it('a ship that fails leaves no event, and a failed publish does not ship', async () => {
    await entitle('pulse');
    const unlabeled = await packedOrder(false);
    expect((await shipOrders(w.db, w.ctx, { orderIds: [unlabeled] })).failed).toHaveLength(1);
    expect(await sent()).toEqual([]);
    // The outbox insert is part of the ship: when it cannot be written, nothing is shipped (D6).
    const id = await packedOrder();
    await w.t.pg.exec('alter table core.event_deliveries add constraint closed check (false) not valid');
    expect((await shipOrders(w.db, w.ctx, { orderIds: [id] })).failed).toHaveLength(1);
    expect((await order(id)).status).toBe('Ready to Ship');
    await w.t.pg.exec('alter table core.event_deliveries drop constraint closed');
    expect((await shipOrders(w.db, w.ctx, { orderIds: [id] })).failed).toEqual([]);
    expect((await sent()).map((e) => e.entity_id)).toEqual([id]);
  });
});
