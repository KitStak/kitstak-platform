/**
 * `work_order.released.v1` (EVT-06): allocation writes the event in the transaction that moves a
 * work order with picking to In Process, for the destinations the organization has. A shortage
 * releases nothing.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { warehouseOrgId } from '@/server/auth/credentials';
import { createWorkOrder } from '@/server/repositories/work-orders';
import { allocateWorkOrderWith } from '@/server/repositories/work-orders-commands';
import { dropEventOutbox, setupEventOutbox } from '../ledger/event-outbox';
import { createKitWorld, stock, woInput, type KitWorld } from '../work-orders-kitting/kit-world';

interface Sent {
  consumer: string;
  source: string;
  entity_id: string;
  body: { tenantId: string; entityVersion: number; payload: Record<string, unknown> };
}

describe('Allocation publishes work_order.released.v1', () => {
  let w: KitWorld;
  let orgId: string;
  let moduleCheck: string | undefined;

  const sent = async () =>
    (
      await w.t.pg.query<Sent>(
        `select d.consumer, e.source, e.entity_id, e.body
           from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
          where e.kind='work_order.released.v1' order by e.sequence_no, d.consumer`,
      )
    ).rows;
  const entitle = (module: string) =>
    w.t.pg.query(
      `insert into core.entitlements(id,org_id,module,status,source)
       values(gen_random_uuid(),$1,$2,'active','manual')`,
      [orgId, module],
    );
  /** 10 kits with picking: 20 of the first component and 10 of the second. */
  const pickingWo = () =>
    createWorkOrder(
      w.db,
      w.wctx,
      woInput(w, {
        code: 'WO-EVT',
        type: 'Work Order with Picking',
        requestedQty: 10,
        components: [{ componentProductId: w.productId }, { componentProductId: w.product2Id }],
      }),
    );

  beforeEach(async () => {
    w = await createKitWorld();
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

  it('one event per release, for Crew and Pulse only', async () => {
    for (const app of ['crew', 'pulse', 'projects']) await entitle(app);
    await stock(w, w.productId, 50);
    await stock(w, w.product2Id, 50);
    const wo = await pickingWo();
    expect((await allocateWorkOrderWith(w.db, w.wctx, wo.id)).status).toBe('In Process');
    const row = (
      await w.db.select().from(schema.workOrders).where(eq(schema.workOrders.id, wo.id)).limit(1)
    )[0]!;
    const events = await sent();
    // Projects is a contract consumer with no live route yet.
    expect(events.map((e) => e.consumer)).toEqual(['crew', 'pulse']);
    expect(events[0]).toMatchObject({ source: 'wms', entity_id: wo.id });
    expect(events[0]!.body).toMatchObject({
      tenantId: orgId,
      entityVersion: row.version,
      payload: {
        workOrderId: wo.id,
        code: row.code,
        buildId: null,
        customerId: w.clientId,
        kitItemId: row.kitProductId,
        quantity: 10,
        warehouseId: w.warehouseId,
      },
    });
  });

  it('a shortage releases nothing', async () => {
    await entitle('crew');
    await stock(w, w.productId, 1);
    const wo = await pickingWo();
    expect((await allocateWorkOrderWith(w.db, w.wctx, wo.id)).status).toBe('Shortage');
    expect(await sent()).toEqual([]);
  });

  it('an organization without the consumers gets no event, and the work order is still released', async () => {
    await stock(w, w.productId, 50);
    await stock(w, w.product2Id, 50);
    const wo = await pickingWo();
    expect((await allocateWorkOrderWith(w.db, w.wctx, wo.id)).status).toBe('In Process');
    expect(await sent()).toEqual([]);
  });
});
