/**
 * F-22: after shipping SO000003, Shipments said "Shipment mail sent: No" with no reason. Nothing sent
 * a shipment email at all, and customer email is held on this install until EMAIL_CUSTOMER_SENDS is
 * on. Shipping now sends the customer's email and records what happened, and Shipments says it.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/server/db/schema';
import { createOrder } from '@/server/domain/orders';
import { notifyShipped, SHIPMENT_MAIL_NOTES } from '@/server/repositories/shipment-mail';
import type { OutboundMail } from '@/server/repositories/company-mail';
import { shipmentMailText } from '@/lib/grid-defs/shipping/shipments';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
const env = { ...process.env };

beforeEach(async () => {
  w = await createWorld();
  delete process.env.EMAIL_CUSTOMER_SENDS;
  delete process.env.EMAIL_CUSTOMER_ALLOWLIST;
  delete process.env.RESEND_API_KEY;
});
afterEach(async () => {
  process.env = { ...env };
  await w.close();
});

/** An order that has shipped with one package (label), as the ship step leaves it. */
async function shippedOrder(extra: Record<string, unknown> = {}): Promise<string> {
  const o = await createOrder(
    w.db,
    w.ctx,
    orderInput(w, [{ productId: w.productId, quantity: 1 }], { storeOrderNumber: '#1003', ...extra }),
  );
  await w.db
    .update(schema.shipmentOrders)
    .set({ status: 'Shipped' })
    .where(eq(schema.shipmentOrders.id, o.id));
  await w.db.insert(schema.shipments).values({
    orderId: o.id,
    warehouseId: w.warehouseId,
    clientId: w.clientId,
    carrierCode: 'UPS',
    serviceName: 'Ground',
    trackingNumber: '1Z999AA10123456784',
    weight: 16,
    length: 10,
    width: 8,
    height: 4,
    actualShipmentAt: new Date().toISOString(),
  });
  return o.id;
}

async function label(orderId: string) {
  return (await w.db.select().from(schema.shipments).where(eq(schema.shipments.orderId, orderId)))[0]!;
}

const fmt = (iso: string) => iso.slice(0, 10);

describe('F-22 shipment email', () => {
  it('records Held, with the reason, while customer email is turned off on the server', async () => {
    const id = await shippedOrder();
    const out = await notifyShipped(w.db, [id]);
    expect(out).toEqual([{ orderId: id, status: 'Held', note: SHIPMENT_MAIL_NOTES.held }]);
    const row = await label(id);
    expect(row.shipmentMailSentAt).toBeNull();
    expect(shipmentMailText(row, fmt).text).toBe('Held: Customer email is turned off on this server');
  });

  it('sends one email with the tracking and stamps the time', async () => {
    const id = await shippedOrder();
    const sent: OutboundMail[] = [];
    const send = vi.fn(async (_db: unknown, mail: OutboundMail) => {
      sent.push(mail);
      return { transport: 'resend' as const, delivered: true };
    });
    const out = await notifyShipped(w.db, [id], { send, now: () => new Date('2026-12-08T15:00:00Z') });
    expect(out[0]?.status).toBe('Sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'jane@example.com', audience: 'customer' });
    expect(sent[0]?.subject).toBe('Your order #1003 has shipped');
    expect(sent[0]?.text).toContain('1Z999AA10123456784');
    const row = await label(id);
    expect(row.shipmentMailSentAt).toBe('2026-12-08T15:00:00.000Z');
    expect(shipmentMailText(row, fmt).text).toBe('Yes · 2026-12-08');
    // Shipping the same order again does not email twice.
    expect(await notifyShipped(w.db, [id], { send })).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says why when email delivery is not set up', async () => {
    process.env.EMAIL_CUSTOMER_SENDS = 'on';
    const id = await shippedOrder();
    await notifyShipped(w.db, [id]);
    expect(shipmentMailText(await label(id), fmt).text).toBe(`No: ${SHIPMENT_MAIL_NOTES.notSetUp}`);
  });

  it('says why when the order has no customer email', async () => {
    const id = await shippedOrder({ customerEmail: '' });
    const send = vi.fn();
    await notifyShipped(w.db, [id], { send });
    expect(send).not.toHaveBeenCalled();
    expect(shipmentMailText(await label(id), fmt).text).toBe('No: The order has no customer email');
  });

  it('does not send when shipment emails are turned off in Company settings', async () => {
    await w.db.insert(schema.companySettings).values({
      id: 'company',
      displayName: 'Test',
      fullName: 'Test Co',
      defaults: { mail: { shipmentEmails: false } } as never,
    });
    const id = await shippedOrder();
    const send = vi.fn();
    await notifyShipped(w.db, [id], { send });
    expect(send).not.toHaveBeenCalled();
    expect(shipmentMailText(await label(id), fmt).text).toBe(
      'No: Shipment emails are off in Company settings',
    );
  });

  it('records a refused send as not sent, with the message, and never throws', async () => {
    const id = await shippedOrder();
    const send = vi.fn(async () => {
      throw new Error('Domain not verified');
    });
    const out = await notifyShipped(w.db, [id], { send });
    expect(out[0]).toMatchObject({ status: 'Failed', note: 'Could not send: Domain not verified' });
    expect(shipmentMailText(await label(id), fmt).text).toBe('No: Could not send: Domain not verified');
  });

  it('ignores orders that have not shipped', async () => {
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 1 }]));
    expect(await notifyShipped(w.db, [o.id])).toEqual([]);
  });
});
