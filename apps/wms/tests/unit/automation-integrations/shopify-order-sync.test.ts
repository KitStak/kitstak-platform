/**
 * F-47 / F-48: Shopify cancellations and order edits reach orders that were already downloaded.
 * Download Orders asks Shopify for every order updated since the last run (any status), cancels
 * WMS orders that have not started picking, applies quantity edits to unallocated orders, and
 * holds or flags anything further along so a person decides.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { channelSettingsSchema, type ChannelSettingsInput } from '@/lib/domain-types';
import { allocateOrders } from '@/server/domain/allocation';
import { ledger } from '@/server/domain/ledger';
import { encryptCredentials } from '@/server/integrations/crypto';
import { runChannelMethod } from '@/server/integrations/runtime/channel-runtime';
import type { AuthContext } from '@/server/auth/context';
import { getChannelConnection, listChannelConnections } from '@/server/repositories/channels';
import { getRun } from '@/server/repositories/integration-logs';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let feed: Record<string, unknown>[] = [];
let calls: URL[] = [];

beforeEach(async () => {
  w = await createWorld();
  feed = [];
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      const path = url.pathname.replace(/^\/admin\/api\/[^/]+\//, '');
      const body = path === 'orders.json' ? { orders: feed } : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await w.close();
});

interface LineSpec {
  readonly id: number;
  readonly sku: string;
  readonly quantity: number;
  readonly current?: number;
  readonly price?: number;
}

function shopifyOrder(
  id: number,
  name: string,
  lines: readonly LineSpec[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const items = lines.map((l) => ({
    id: l.id,
    product_id: 9000 + l.id,
    sku: l.sku,
    title: l.sku,
    quantity: l.quantity,
    current_quantity: l.current ?? l.quantity,
    fulfillable_quantity: l.current ?? l.quantity,
    price: String(l.price ?? 48),
    requires_shipping: true,
  }));
  const total = items.reduce((s, l) => s + Number(l.price) * l.quantity, 0);
  const current = items.reduce((s, l) => s + Number(l.price) * l.current_quantity, 0);
  return {
    id,
    name,
    created_at: '2026-12-05T18:00:00-06:00',
    updated_at: '2026-12-05T18:00:00-06:00',
    financial_status: 'paid',
    cancelled_at: null,
    cancel_reason: null,
    tags: '',
    email: 'buyer@example.com',
    total_price: total.toFixed(2),
    current_total_price: current.toFixed(2),
    subtotal_price: total.toFixed(2),
    current_subtotal_price: current.toFixed(2),
    line_items: items,
    shipping_address: {
      first_name: 'Jane',
      last_name: 'Doe',
      address1: '200 Oak Ave',
      city: 'Little Rock',
      province_code: 'AR',
      zip: '72201',
      country: 'United States',
    },
    ...extra,
  };
}

async function shopifyStore(settings: ChannelSettingsInput = {}) {
  const c = (
    await w.db
      .insert(schema.channelConnections)
      .values({
        provider: 'shopify',
        storeName: 'test-store',
        clientId: w.clientId,
        distribution: 'Custom App',
        authMethod: 'Access Token',
        apiVersion: 'Rest API',
        status: 'Completed',
        credentialsEnc: encryptCredentials({ accessToken: 'shpat_test' }),
        settings: channelSettingsSchema.parse({
          ...settings,
          orders: { skipAddressVerification: true, ...(settings.orders ?? {}) },
        }),
      })
      .returning()
  )[0];
  await w.db.insert(schema.channelLocationMappings).values({
    connectionId: c.id,
    channelLocationId: '1',
    channelLocationName: 'Main',
    warehouseId: w.warehouseId,
  });
  const method = (
    await w.db
      .insert(schema.channelMethods)
      .values({ connectionId: c.id, method: 'Download Orders', status: 'Active', intervalMinutes: 15 })
      .returning()
  )[0];
  return { c, method };
}

const download = async (methodId: string, manual = false) =>
  await runChannelMethod(w.db, methodId, { manual });

async function orderByNumber(number: string) {
  const o = (
    await w.db
      .select()
      .from(schema.shipmentOrders)
      .where(eq(schema.shipmentOrders.storeOrderNumber, number))
      .limit(1)
  )[0];
  if (!o) throw new Error(`No WMS order for ${number}`);
  const lines = await w.db.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id));
  return { o, lines };
}

const notesOf = async (orderId: string) =>
  (
    await w.db
      .select()
      .from(schema.entityNotes)
      .where(
        and(eq(schema.entityNotes.entityType, 'shipment_order'), eq(schema.entityNotes.entityId, orderId)),
      )
  ).map((n) => n.body);

async function stock(qty = 10) {
  for (const productId of [w.productId, w.product2Id])
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId,
      locationId: w.loc.storageA,
      qty,
    });
}

const allocatedTotal = async () =>
  (await w.db.select().from(schema.inventory)).reduce((s, r) => s + r.allocated, 0);

describe('Shopify Download Orders query', () => {
  it('asks for orders of any status updated since the last successful run', async () => {
    const { method } = await shopifyStore();
    await download(method.id);
    await download(method.id);
    const orderCalls = calls.filter((u) => u.pathname.endsWith('/orders.json'));
    expect(orderCalls).toHaveLength(2);
    expect(orderCalls[0]?.searchParams.get('status')).toBe('any');
    expect(orderCalls[1]?.searchParams.get('updated_at_min')).toBeTruthy();
  });
});

describe('F-47: Shopify cancellations', () => {
  it('cancels an open WMS order and records why, even when payment filters exclude refunds', async () => {
    const { method } = await shopifyStore({ paymentStatuses: ['paid'] });
    feed = [shopifyOrder(5011, '#1011', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 2 }])];
    expect((await download(method.id)).success).toBe(1);
    expect((await orderByNumber('#1011')).o.status).toBe('Open');

    feed = [
      shopifyOrder(5011, '#1011', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 2, current: 0 }], {
        cancelled_at: '2026-12-05T18:34:00-06:00',
        cancel_reason: 'customer',
        financial_status: 'refunded',
        updated_at: '2026-12-05T18:34:10-06:00',
      }),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(0);
    expect(run.success).toBe(1);

    const { o, lines } = await orderByNumber('#1011');
    expect(o.status).toBe('Cancelled');
    expect(o.cancelledAt).toBeTruthy();
    const reason = (
      await w.db
        .select()
        .from(schema.lookupValues)
        .where(eq(schema.lookupValues.id, o.cancelReasonId ?? ''))
    )[0];
    expect(reason?.type).toBe('so_cancel_reason');
    expect(reason?.name).toBe('Cancelled on store');
    expect(lines.every((l) => l.cancelledQuantity === l.quantity)).toBe(true);
    expect((await notesOf(o.id)).join('\n')).toMatch(/Cancelled in Shopify/);
    const log = await w.db
      .select()
      .from(schema.changeLog)
      .where(and(eq(schema.changeLog.entityId, o.id), eq(schema.changeLog.field, 'status')));
    expect(log.some((r) => r.toValue === 'Cancelled')).toBe(true);
  });

  it('cancels an allocated order and releases its allocations (manual download too)', async () => {
    const { method } = await shopifyStore();
    await stock();
    feed = [shopifyOrder(5012, '#1012', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3 }])];
    await download(method.id, true);
    const before = await orderByNumber('#1012');
    await allocateOrders(w.db, w.ctx, { orderIds: [before.o.id], warehouseId: w.warehouseId });
    expect((await orderByNumber('#1012')).o.status).toBe('Ready to Pick');
    expect(await allocatedTotal()).toBe(3);

    feed = [
      shopifyOrder(5012, '#1012', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, current: 0 }], {
        cancelled_at: '2026-12-05T18:34:00-06:00',
      }),
    ];
    await download(method.id, true);
    expect((await orderByNumber('#1012')).o.status).toBe('Cancelled');
    expect(await allocatedTotal()).toBe(0);
  });

  it('holds a cancelled order that is past picking but still holdable, once', async () => {
    const { method } = await shopifyStore();
    feed = [shopifyOrder(5013, '#1013', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    const { o } = await orderByNumber('#1013');
    await w.db
      .update(schema.shipmentOrders)
      .set({ status: 'Ready to Ship' })
      .where(eq(schema.shipmentOrders.id, o.id));

    feed = [
      shopifyOrder(5013, '#1013', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, current: 0 }], {
        cancelled_at: '2026-12-05T18:34:00-06:00',
      }),
    ];
    await download(method.id);
    await download(method.id);
    expect((await orderByNumber('#1013')).o.status).toBe('On Hold');
    const notes = await notesOf(o.id);
    expect(notes.filter((n) => /Cancelled in Shopify/.test(n))).toHaveLength(1);
    expect(notes[0]).toMatch(/^Hold reason: /);
  });

  it('flags a shipped order without changing it and alerts admins', async () => {
    const { method } = await shopifyStore();
    feed = [shopifyOrder(5014, '#1014', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    const { o } = await orderByNumber('#1014');
    await w.db
      .update(schema.shipmentOrders)
      .set({ status: 'Shipped' })
      .where(eq(schema.shipmentOrders.id, o.id));

    feed = [
      shopifyOrder(5014, '#1014', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, current: 0 }], {
        cancelled_at: '2026-12-05T18:34:00-06:00',
      }),
    ];
    await download(method.id);
    await download(method.id);
    expect((await orderByNumber('#1014')).o.status).toBe('Shipped');
    expect((await notesOf(o.id)).filter((n) => /Cancelled in Shopify/.test(n))).toHaveLength(1);
    const alerts = await w.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.kind, 'integration.store_order_changed'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.title).toContain(o.code);
  });

  it('never imports an order that was already cancelled on the store', async () => {
    const { method } = await shopifyStore();
    feed = [
      shopifyOrder(5015, '#1015', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1, current: 0 }], {
        cancelled_at: '2026-12-05T18:34:00-06:00',
      }),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(0);
    expect(
      await w.db
        .select()
        .from(schema.shipmentOrders)
        .where(eq(schema.shipmentOrders.storeOrderNumber, '#1015')),
    ).toHaveLength(0);
  });
});

describe('F-48: Shopify order edits', () => {
  it('applies a quantity edit to an unallocated order and recalculates totals', async () => {
    const { method } = await shopifyStore();
    feed = [shopifyOrder(5009, '#1009', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, price: 48 }])];
    await download(method.id);
    const first = await orderByNumber('#1009');
    expect(first.o.totalQuantity).toBe(3);
    expect(first.o.salesPrice).toBe(144);

    feed = [
      shopifyOrder(5009, '#1009', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, current: 2, price: 48 }], {
        updated_at: '2026-12-05T18:35:00-06:00',
      }),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(0);
    expect(run.success).toBe(1);

    const { o, lines } = await orderByNumber('#1009');
    expect(o.status).toBe('Open');
    expect(lines.map((l) => l.quantity)).toEqual([2]);
    expect(lines[0]?.id).toBe(first.lines[0]?.id);
    expect(o.totalQuantity).toBe(2);
    expect(o.salesPrice).toBe(96);
    expect(o.version).toBeGreaterThan(first.o.version);
    const qtyLog = await w.db
      .select()
      .from(schema.changeLog)
      .where(and(eq(schema.changeLog.parentEntityId, o.id), eq(schema.changeLog.field, 'quantity')));
    expect(qtyLog.some((r) => r.fromValue === '3' && r.toValue === '2')).toBe(true);

    expect((await notesOf(o.id)).some((n) => /price changed/.test(n))).toBe(false);

    // Nothing changed on the store since: the next run leaves the order alone.
    const again = await download(method.id);
    expect(again.success + again.error).toBe(0);
    expect((await orderByNumber('#1009')).o.version).toBe(o.version);
  });

  it('removes a line that was taken off the Shopify order', async () => {
    const { method } = await shopifyStore();
    feed = [
      shopifyOrder(5010, '#1010', [
        { id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 10 },
        { id: 2, sku: 'MLT-GADGET-02', quantity: 2, price: 20 },
      ]),
    ];
    await download(method.id);
    feed = [
      shopifyOrder(5010, '#1010', [
        { id: 1, sku: 'MLT-WIDGET-01', quantity: 1, price: 10 },
        { id: 2, sku: 'MLT-GADGET-02', quantity: 2, current: 0, price: 20 },
      ]),
    ];
    await download(method.id);
    const { o, lines } = await orderByNumber('#1010');
    expect(lines.map((l) => l.productId)).toEqual([w.productId]);
    expect(o.totalQuantity).toBe(1);
    expect(o.salesPrice).toBe(10);
  });

  it('holds an allocated order for review instead of shipping the old quantities', async () => {
    const { method } = await shopifyStore();
    await stock();
    feed = [shopifyOrder(5016, '#1016', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, price: 48 }])];
    await download(method.id);
    const before = await orderByNumber('#1016');
    await allocateOrders(w.db, w.ctx, { orderIds: [before.o.id], warehouseId: w.warehouseId });

    feed = [
      shopifyOrder(5016, '#1016', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, current: 2, price: 48 }]),
    ];
    await download(method.id);
    await download(method.id);
    const { o, lines } = await orderByNumber('#1016');
    expect(o.status).toBe('On Hold');
    expect(lines.map((l) => l.quantity)).toEqual([3]);
    const notes = await notesOf(o.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Hold reason: Shopify order #1016 was edited/);
    expect(notes[0]).toContain('MLT-WIDGET-01 3 to 2');
  });

  it('flags a price-only edit (discount added) once, without holding or changing the order', async () => {
    const { method } = await shopifyStore();
    feed = [shopifyOrder(5017, '#1017', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, price: 48 }])];
    await download(method.id);
    const first = await orderByNumber('#1017');

    feed = [
      shopifyOrder(5017, '#1017', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, price: 48 }], {
        current_subtotal_price: '120.00',
        current_total_price: '120.00',
        updated_at: '2026-12-05T18:40:00-06:00',
      }),
    ];
    const run = await download(method.id);
    expect(run.error).toBe(0);
    await download(method.id);

    const { o, lines } = await orderByNumber('#1017');
    expect(o.status).toBe('Open');
    expect(o.version).toBe(first.o.version);
    expect(lines.map((l) => l.quantity)).toEqual([3]);
    expect(o.salesPrice).toBe(144);
    const notes = (await notesOf(o.id)).filter((n) => /price changed/.test(n));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Shopify order #1017 price changed: item subtotal 144.00 to 120.00');
    const alerts = await w.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.kind, 'integration.store_order_changed'));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.title).toContain(o.code);

    // A second, different price change is flagged again.
    feed = [
      shopifyOrder(5017, '#1017', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, price: 48 }], {
        current_subtotal_price: '100.00',
      }),
    ];
    await download(method.id);
    expect((await notesOf(o.id)).filter((n) => /price changed/.test(n))).toHaveLength(2);
  });
});

describe('F-56: Last order on the channel row', () => {
  const auth = () => {
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    return {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  };
  const row = async (id: string) =>
    (await listChannelConnections(w.db, auth(), 'shopify')).find((r) => r.id === id);

  it('shows the newest imported order', async () => {
    const { c, method } = await shopifyStore();
    expect((await row(c.id))?.lastOrderAt).toBeNull();
    feed = [
      shopifyOrder(5021, '#1021', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }]),
      shopifyOrder(5022, '#1022', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }], {
        created_at: '2026-12-05T19:30:00-06:00',
      }),
    ];
    expect((await download(method.id)).success).toBe(2);
    expect((await row(c.id))?.lastOrderAt).toBe('2026-12-05T19:30:00-06:00');
  });

  it('counts orders the download matched by store name when they are not linked to this connection', async () => {
    // The store was connected before, and that connection was deleted: its orders stay but lose the link.
    const { c, method } = await shopifyStore();
    feed = [shopifyOrder(5023, '#1023', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    await w.db
      .update(schema.shipmentOrders)
      .set({ channelConnectionId: null })
      .where(eq(schema.shipmentOrders.storeOrderNumber, '#1023'));

    const run = await download(method.id);
    expect(run.error).toBe(0);
    expect(await w.db.select().from(schema.shipmentOrders)).toHaveLength(1);
    expect((await row(c.id))?.lastOrderAt).toBe('2026-12-05T18:00:00-06:00');
    expect((await getChannelConnection(w.db, auth(), c.id)).counts.orders).toBe(1);
  });

  it('ignores unlinked orders from another store', async () => {
    const { c, method } = await shopifyStore();
    feed = [shopifyOrder(5024, '#1024', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }])];
    await download(method.id);
    await w.db
      .update(schema.shipmentOrders)
      .set({ channelConnectionId: null, storeName: 'other-store' })
      .where(eq(schema.shipmentOrders.storeOrderNumber, '#1024'));
    expect((await row(c.id))?.lastOrderAt).toBeNull();
    expect((await getChannelConnection(w.db, auth(), c.id)).counts.orders).toBe(0);
  });
});

describe('F-57: run detail', () => {
  const auth = () => {
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    return {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  };

  it('splits a download into imported, store changes applied and failed', async () => {
    const { method } = await shopifyStore();
    feed = [shopifyOrder(5031, '#1031', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3 }])];
    await download(method.id);

    feed = [
      shopifyOrder(5031, '#1031', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 3, current: 2 }], {
        updated_at: '2026-12-05T18:35:00-06:00',
      }),
      shopifyOrder(5032, '#1032', [{ id: 1, sku: 'MLT-WIDGET-01', quantity: 1 }]),
      shopifyOrder(5033, '#1033', [{ id: 1, sku: 'NOT-A-SKU', quantity: 1 }]),
    ];
    const run = await download(method.id);
    expect(run.runId).toBeTruthy();
    const d = await getRun(w.db, auth(), run.runId as string, 1, 50, false);
    expect(d.breakdown).toEqual({ imported: 1, storeChanges: 1, failed: 1 });
    expect(d.items.map((i) => i.storeOrderNumber).sort()).toEqual(['#1031', '#1032', '#1033']);
  });
});
