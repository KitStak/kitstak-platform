/**
 * WMS publishes the brief's workflow events (EVT-06) in the transaction that makes the change, so
 * an event exists only when the change committed (EVT-02, decision D6).
 *
 * - The contract is checked before the insert. A record that does not fit it (an old client id
 *   that is not a Core customer, for example) publishes nothing and the change still commits: the
 *   consumers' timed pulls stay as the net. Only the outbox insert itself fails closed.
 * - A warehouse that belongs to no organization, or a standalone install without the platform's
 *   event tables, publishes nothing.
 * - A delivery is written only for the live destinations the organization has (D5).
 */
import { publishFact } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { dbGet } from '@/server/db/sql';
import type { DomainCtx, Tx } from '@/server/domain/types';
import { bridgeDb } from '@/server/ledger/bill-changes';
import { log } from '@/server/log';
import { orgIdForDb } from '@/server/tenancy/registry';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
};

/** The organization to publish for, or null when this warehouse has nowhere to publish. */
async function eventOrg(tx: Tx): Promise<string | null> {
  const platform = await dbGet<{ ok: boolean }>(
    tx,
    sql`SELECT to_regclass('core.event_outbox') IS NOT NULL AND to_regclass('core.entitlements') IS NOT NULL AS ok`,
  );
  return platform?.ok ? await orgIdForDb(tx) : null;
}

export interface ShippedOrder {
  readonly id: string;
  readonly clientId: string;
  /** The order's row version after the ship update. */
  readonly version: number;
  readonly shippedAt: Date;
  readonly units: number;
  readonly carrier: string | null;
  readonly tracking: string | null;
  /** Carrier label charges in the label currency's major unit; empty when it shipped without a label. */
  readonly labelCosts: readonly number[];
  readonly currency: string | null;
}

/** `shipment.confirmed.v1`: one per order, when Ship moves it to Shipped or Partially Shipped. */
export async function publishShipmentConfirmed(tx: Tx, ctx: DomainCtx, order: ShippedOrder): Promise<void> {
  const orgId = await eventOrg(tx);
  if (!orgId) return;
  const cents = order.labelCosts.length
    ? Math.round(order.labelCosts.reduce((sum, cost) => sum + cost, 0) * 100)
    : null;
  const result = await publishFact(bridgeDb(tx), orgId, 'shipment.confirmed.v1', {
    actorId: ctx.userId && UUID.test(ctx.userId) ? ctx.userId : null,
    entityId: order.id,
    entityVersion: order.version,
    payload: {
      shipmentOrderId: order.id,
      customerId: order.clientId,
      shippedAt: order.shippedAt.toISOString(),
      carrier: text(order.carrier),
      tracking: text(order.tracking),
      units: order.units,
      labelCostCents: cents === null ? null : String(cents),
      currency: order.currency ?? 'USD',
    },
  });
  if (result === 'invalid')
    log.warn('wms.workflow_event_skipped', { kind: 'shipment.confirmed.v1', entityId: order.id });
}
