/**
 * The customer's shipment email (F-22). Called after orders ship (Ship on the order, the packing
 * station's auto-ship, Ship on a shipment plan). One email per order, with every package that
 * shipped and has not been emailed yet, and the outcome is written on those packages so Shipments
 * says what really happened:
 *
 *   Sent      the email went out (shipment_mail_sent_at is the time)
 *   Held      customer email is turned off on this server (EMAIL_CUSTOMER_SENDS is not on)
 *   Not sent  shipment emails are off, the order has no customer email, or email is not set up
 *   Failed    the mail service refused it (the note has its message)
 *
 * An order a shipment plan shipped on its Manifest/BOL with no parcel label (F-78) has no package to
 * write on: it gets the email without tracking, and the outcome goes in the order's history.
 *
 * Never throws: a mail problem must not undo or fail a shipment.
 */
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import * as s from '@/server/db/schema';
import { log } from '@/server/log';
import type { ShipmentMailStatus } from '@/lib/enums';
import type { DomainCtx } from '@/server/domain/types';
import { isCustomerPickup } from '@/lib/customer-pickup';
import { trackingUrl } from '@/lib/grid-defs/shipping/shipments';
import { orderShippedEmail } from '@/server/mail/templates';
import { renderText } from '@kitstak/mail/layout';
import { sendCompanyMail, shipmentEmailsOn, type MailResult, type OutboundMail } from './company-mail';

export const SHIPMENT_MAIL_NOTES = {
  off: 'Shipment emails are off in Company settings',
  noEmail: 'The order has no customer email',
  held: 'Customer email is turned off on this server',
  notSetUp: 'Email delivery is not set up',
} as const;

export interface ShipmentMailOutcome {
  readonly orderId: string;
  readonly status: ShipmentMailStatus;
  readonly note: string | null;
}

export interface ShipmentMailDeps {
  readonly send?: (db: AppDb, mail: OutboundMail) => Promise<MailResult>;
  readonly now?: () => Date;
  /**
   * The orders just shipped on a shipment plan's Manifest/BOL (F-78), by this user: one with no
   * package to email about still gets the email, without tracking.
   */
  readonly billOfLading?: DomainCtx;
}

const SHIPPED = new Set(['Shipped', 'Partially Shipped', 'Delivered']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Sent / Held / Not sent from what `sendCompanyMail` reported. PURE. */
export function outcomeOf(result: MailResult): { status: ShipmentMailStatus; note: string | null } {
  if (result.held) return { status: 'Held', note: SHIPMENT_MAIL_NOTES.held };
  if (!result.delivered) return { status: 'Not sent', note: SHIPMENT_MAIL_NOTES.notSetUp };
  return { status: 'Sent', note: null };
}

async function notifyOne(
  db: AppDb,
  orderId: string,
  enabled: boolean,
  deps: ShipmentMailDeps,
): Promise<ShipmentMailOutcome | null> {
  const o = s.shipmentOrders;
  const order = (
    await db
      .select({
        id: o.id,
        code: o.code,
        storeOrderNumber: o.storeOrderNumber,
        customerName: o.customerName,
        customerEmail: o.customerEmail,
        status: o.status,
        carrier: o.carrier,
        shippingService: o.shippingService,
        brand: s.clients.name,
      })
      .from(o)
      .innerJoin(s.clients, eq(s.clients.id, o.clientId))
      .where(eq(o.id, orderId))
      .limit(1)
  )[0];
  if (!order || !SHIPPED.has(order.status)) return null;
  const sh = s.shipments;
  const packages = await db
    .select({
      id: sh.id,
      carrierCode: sh.carrierCode,
      serviceName: sh.serviceName,
      trackingNumber: sh.trackingNumber,
    })
    .from(sh)
    .where(
      and(
        eq(sh.orderId, order.id),
        ne(sh.labelStatus, 'Voided'),
        isNull(sh.shipmentMailStatus),
        isNull(sh.shipmentMailSentAt),
      ),
    )
    .orderBy(sh.packageSeq);
  // A customer pickup did not go on the truck: it has no shipment email (F-06).
  const bol = packages.length === 0 && !isCustomerPickup(order) ? deps.billOfLading : undefined;
  if (packages.length === 0 && !bol) return null;

  const to = order.customerEmail.trim();
  let outcome: { status: ShipmentMailStatus; note: string | null };
  if (!enabled) outcome = { status: 'Not sent', note: SHIPMENT_MAIL_NOTES.off };
  else if (!EMAIL.test(to)) outcome = { status: 'Not sent', note: SHIPMENT_MAIL_NOTES.noEmail };
  else {
    const content = orderShippedEmail({
      brand: order.brand,
      customerName: order.customerName,
      orderNumber: order.storeOrderNumber?.trim() || order.code,
      packages: packages.map((p) => ({
        carrier: p.carrierCode,
        service: p.serviceName,
        trackingNumber: p.trackingNumber,
        trackingUrl: trackingUrl(p.carrierCode, p.trackingNumber),
      })),
    });
    try {
      outcome = outcomeOf(
        await (deps.send ?? sendCompanyMail)(db, {
          to,
          audience: 'customer',
          subject: content.subject,
          text: renderText(content),
          content,
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The email could not be sent';
      outcome = { status: 'Failed', note: `Could not send: ${message}`.slice(0, 300) };
    }
  }
  if (bol) {
    await db.insert(s.changeLog).values({
      entityType: 'shipment_order',
      entityId: order.id,
      entityCode: order.code,
      type: 'Update',
      field: 'shipmentMail',
      fieldLabel: 'Shipment email',
      toValue: outcome.status,
      message: `Shipment email (shipped on the shipment plan's Manifest/BOL): ${outcome.status}${outcome.note ? ` · ${outcome.note}` : ''}`,
      userId: bol.userId,
      source: bol.source,
    });
    return { orderId: order.id, ...outcome };
  }
  await db
    .update(sh)
    .set({
      shipmentMailStatus: outcome.status,
      shipmentMailNote: outcome.note,
      ...(outcome.status === 'Sent'
        ? { shipmentMailSentAt: (deps.now?.() ?? new Date()).toISOString() }
        : {}),
    })
    .where(
      inArray(
        sh.id,
        packages.map((p) => p.id),
      ),
    );
  return { orderId: order.id, ...outcome };
}

/** Emails the customer of each order that just shipped and records the outcome. Never throws. */
export async function notifyShipped(
  db: AppDb,
  orderIds: readonly string[],
  deps: ShipmentMailDeps = {},
): Promise<ShipmentMailOutcome[]> {
  if (orderIds.length === 0) return [];
  const out: ShipmentMailOutcome[] = [];
  try {
    const enabled = await shipmentEmailsOn(db);
    for (const id of orderIds) {
      const outcome = await notifyOne(db, id, enabled, deps);
      if (outcome) out.push(outcome);
    }
  } catch (error) {
    log.warn('shipment email step failed', {
      component: 'mail',
      err: error instanceof Error ? error.message : String(error),
    });
  }
  return out;
}
