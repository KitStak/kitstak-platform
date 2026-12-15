import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { purchaseOrders, purchaseOrderLines } from '@/server/db/schema';
import { expect, it, vi } from 'vitest';
import { createWorld } from './fixtures';
import {
  publishReleasedOrder,
  publishReceivedStock,
  publishConfirmedShipment,
} from '@/server/domain/warehouse-events';
import { orgIdForDb } from '@/server/tenancy/registry';

vi.mock('@/server/tenancy/registry', async (original) => ({
  ...(await original<typeof import('@/server/tenancy/registry')>()),
  orgIdForDb: vi.fn(),
}));

it('uses scoped transactional receipts across release, PO receiving and final shipment', async () => {
  const w = await createWorld();
  const tenant = randomUUID();
  const pg = w.t.pg;
  try {
    await pg.query(
      "insert into core.organization(id,name,slug,created_at) values ($1,'Test','test-native',now())",
      [tenant],
    );
    for (const name of ['0030_event_outbox', '0032_delivery_operations']) {
      await pg.exec(readFileSync('../../packages/db/drizzle/' + name + '.sql', 'utf8'));
    }
    const base = { id: randomUUID(), warehouseId: w.warehouseId, clientId: w.clientId, version: 3 };
    const wo = {
      ...base,
      code: 'K1',
      kitProductId: w.productId,
      requestedQty: 5,
      plannedFinishAt: '2026-12-15T01:00:00.000Z',
    } as Parameters<typeof publishReleasedOrder>[2];
    const receipt = {
      ...base,
      id: randomUUID(),
      purchaseOrderId: randomUUID(),
      purchaseOrderLineId: null,
      productId: w.productId,
      receivedAt: '2026-12-14T12:00:00Z',
      quantity: 4,
      uomQuantity: 4,
      damageReason: 'Damaged',
    };
    const order = { ...base, id: randomUUID() } as Parameters<typeof publishConfirmedShipment>[2];
    vi.stubEnv('KITSTAK_WMS_EVENTS_PREVIEW_ORG', tenant);
    vi.mocked(orgIdForDb).mockResolvedValueOnce(randomUUID()).mockResolvedValue(tenant);
    await publishReleasedOrder(w.db, w.ctx, wo);
    vi.stubEnv('VERCEL_ENV', 'production');
    await publishReleasedOrder(w.db, w.ctx, wo);
    vi.stubEnv('VERCEL_ENV', undefined);
    const events = async () =>
      (
        await pg.query<{ body: { payload: Record<string, unknown> } }>(
          'select body from core.event_outbox order by sequence_no',
        )
      ).rows.map((r) => r.body.payload);
    expect(await events()).toEqual([]);
    await expect(
      w.db.transaction(async (tx) => {
        await publishReleasedOrder(tx as unknown as typeof w.db, w.ctx, wo);
        throw new Error('rollback warehouse');
      }),
    ).rejects.toThrow('rollback warehouse');
    expect(await events()).toEqual([]);
    await publishReleasedOrder(w.db, w.ctx, wo);
    await publishReceivedStock(w.db, w.ctx, receipt);
    await w.db
      .insert(purchaseOrders)
      .values({
        id: receipt.purchaseOrderId,
        code: 'PO1',
        warehouseId: w.warehouseId,
        clientId: w.clientId,
        vendorName: 'Synthetic',
        status: 'Receiving',
        totalQuantity: 5,
        receivedQuantity: 2,
        purchasePrice: 5,
      });
    const lineId = randomUUID();
    await w.db
      .insert(purchaseOrderLines)
      .values({
        id: lineId,
        purchaseOrderId: receipt.purchaseOrderId,
        productId: w.productId,
        orderedQuantity: 5,
        receivedQuantity: 2,
        unitCost: 1,
        packType: 'Case',
        uomQuantity: 12,
      });
    await publishReceivedStock(w.db, w.ctx, {
      ...receipt,
      id: randomUUID(),
      purchaseOrderLineId: lineId,
      quantity: 1,
      uomQuantity: 12,
    });
    const lines = [
      { orderId: order.id, shippedQuantity: 3, kitParentLineId: null },
      { orderId: order.id, shippedQuantity: 6, kitParentLineId: 'parent' },
    ];
    type Labels = Awaited<ReturnType<Parameters<typeof publishConfirmedShipment>[5]>>;
    const labels = [1, 2].map((i) => ({
      ...base,
      orderId: order.id,
      carrierCode: 'TEST',
      currency: 'USD',
      trackingNumber: 'Parcel' + i,
      shippingCost: 2.45,
      rate: 1.23,
    })) as unknown as Labels;
    await expect(
      publishConfirmedShipment(w.db, w.ctx, order, lines, new Date(), async () => [
        { ...labels[0]!, clientId: w.otherClientId },
      ]),
    ).rejects.toThrow('scope mismatch');
    await publishConfirmedShipment(w.db, w.ctx, order, lines, new Date(), async () => labels);
    await publishConfirmedShipment(
      w.db,
      w.ctx,
      { ...order, shippingChargesBillingType: 'Recipient', version: 4 },
      lines,
      new Date(),
      async () => labels,
    );
    expect(await events()).toMatchObject([
      { dueOn: '2026-12-14', quantity: 5, buildId: null },
      { lines: [{ received: 4, damaged: 4, expected: 0 }] },
      { lines: [{ received: 12, damaged: 12, expected: 48 }] },
      { units: 3, carrier: 'TEST', tracking: null, labelCostCents: '246' },
      { units: 3, labelCostCents: null },
    ]);
    expect((await pg.query('select consumer from core.event_deliveries')).rows).toHaveLength(15);
  } finally {
    vi.unstubAllEnvs();
    await w.close();
  }
}, 60000);
