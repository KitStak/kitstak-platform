/**
 * `inventory.received.v1` (EVT-06): a purchase order receive writes one event in its transaction,
 * for the destinations the organization has, with each touched line as it stands after the receive.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { warehouseOrgId } from '@/server/auth/credentials';
import { createPurchaseOrder } from '@/server/repositories/purchase-orders-commands';
import { receiveAll, receivePurchaseOrder } from '@/server/repositories/purchase-orders-receive';
import { createVendor } from '@/server/repositories/vendors';
import { poCreateSchema, receiveBodySchema } from '@/lib/grid-defs/receiving/po-schemas';
import { vendorFormSchema } from '@/lib/grid-defs/receiving/vendors';
import { dropEventOutbox, setupEventOutbox } from '../ledger/event-outbox';
import { createWorld, type World } from '../foundation/domain/fixtures';

interface Sent {
  consumer: string;
  entity_id: string;
  body: { tenantId: string; entityVersion: number; payload: Record<string, unknown> };
}

describe('Receive publishes inventory.received.v1', () => {
  let w: World;
  let auth: AuthContext;
  let orgId: string;
  let moduleCheck: string | undefined;

  const sent = async () =>
    (
      await w.t.pg.query<Sent>(
        `select d.consumer, e.entity_id, e.body
           from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
          where e.kind='inventory.received.v1' order by e.sequence_no`,
      )
    ).rows;
  const entitle = (app: string) =>
    w.t.pg.query(
      `insert into core.entitlements(id,org_id,module,status,source)
       values(gen_random_uuid(),$1,$2,'active','manual')`,
      [orgId, app],
    );
  const address = {
    name: 'Dock',
    line1: '1 Supply Way',
    line2: '',
    postalCode: '38118',
    city: 'Memphis',
    phone: '',
    country: 'US',
    state: 'TN',
  };
  async function createPo() {
    const vendor = await createVendor(
      w.db,
      w.ctx,
      auth.scope,
      vendorFormSchema.parse({
        clientId: w.clientId,
        displayName: 'Acme Supply',
        vendorName: 'Acme Supply LLC',
        useShipAsBilling: true,
        shipping: address,
      }),
    );
    return await createPurchaseOrder(
      w.db,
      w.ctx,
      auth.scope,
      poCreateSchema.parse({
        warehouseId: w.warehouseId,
        clientId: w.clientId,
        code: 'KS-EVT-PO-1',
        poType: 'Purchase Order',
        poDate: '2026-11-09T15:00:00.000Z',
        vendorId: vendor.id,
        lines: [
          { productId: w.productId, packType: 'Each', orderedQuantity: 10, unitCost: 2.5 },
          { productId: w.product2Id, packType: 'Each', orderedQuantity: 4, unitCost: 7.25 },
        ],
      }),
    );
  }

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

  it('one event per receive, for Projects only, with the touched lines as they stand', async () => {
    for (const app of ['projects', 'ledger']) await entitle(app);
    const po = await createPo();
    const [l1] = po.lines;
    const first = await receivePurchaseOrder(
      w.db,
      w.ctx,
      auth.scope,
      po.id,
      receiveBodySchema.parse({ lines: [{ lineId: l1!.id, quantity: 3, locationId: w.loc.storageA }] }),
    );
    let events = await sent();
    // Ledger is a contract consumer with no live route yet.
    expect(events.map((e) => e.consumer)).toEqual(['projects']);
    expect(events[0]!.entity_id).toBe(first.receiptIds[0]);
    expect(events[0]!.body).toMatchObject({
      tenantId: orgId,
      payload: {
        receiptId: first.receiptIds[0],
        purchaseOrderId: po.id,
        customerId: w.clientId,
        lines: [{ itemId: w.productId, expected: 10, received: 3, damaged: 0 }],
      },
    });
    // The rest arrives: a second event with both lines complete.
    const rest = await receiveAll(w.db, w.ctx, auth.scope, po.id);
    events = await sent();
    expect(events).toHaveLength(2);
    expect(events[1]!.entity_id).toBe(rest.receiptIds[0]);
    expect(events[1]!.body.entityVersion).toBeGreaterThan(events[0]!.body.entityVersion);
    expect(
      [...(events[1]!.body.payload.lines as { itemId: string }[])].sort((a, b) =>
        a.itemId.localeCompare(b.itemId),
      ),
    ).toEqual(
      [
        { itemId: w.productId, expected: 10, received: 10, damaged: 0 },
        { itemId: w.product2Id, expected: 4, received: 4, damaged: 0 },
      ].sort((a, b) => a.itemId.localeCompare(b.itemId)),
    );
  });

  it('an organization without Projects gets no event, and the receive still commits', async () => {
    const po = await createPo();
    const result = await receiveAll(w.db, w.ctx, auth.scope, po.id);
    expect(result.status).toBe('Completed');
    expect(await sent()).toEqual([]);
  });
});
