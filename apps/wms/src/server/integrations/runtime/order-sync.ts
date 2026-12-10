/**
 * Store changes to orders that were already downloaded (F-47, F-48). Download Orders re-reads
 * every order the store changed since the last run; this applies those changes to the matching
 * shipment orders through the regular order commands, so allocations, row versions and the
 * change log behave exactly as they do for a user:
 *  - Cancelled on the store: a WMS order that has not started picking is cancelled (allocations
 *    released). Anything further along is put on hold, or flagged with a note and an admin alert
 *    when it can no longer be held (picking started, packed, shipped).
 *  - Line quantities edited on the store: an unallocated order gets the new lines and totals. An
 *    allocated or later order is held or flagged for review instead of shipping the old lines.
 *  - Price changed with no quantity change (a discount added): noted and flagged to admins; the
 *    order keeps moving because what ships is the same.
 * Every outcome is idempotent: a change that was already applied or flagged is not repeated.
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SoStatus } from '@/lib/enums';
import type { AppDb } from '@/server/api/db';
import * as s from '@/server/db/schema';
import type { OrderLineRow, OrderRow } from '@/server/domain/facts';
import { notify } from '@/server/domain/notify';
import { cancelOrders, holdOrders } from '@/server/domain/orders/commands';
import { updateOrder } from '@/server/domain/orders/create-update';
import type { DomainCtx } from '@/server/domain/types';
import { recordCancelNotes, recordHoldReasons } from '@/server/repositories/orders-bulk';
import { logOrderComment } from '@/server/repositories/orders-commands';
import { insertRma, shippableOrder } from '@/server/repositories/returns';
import type { Scope } from '@/server/auth/scope';
import type { ChannelConnectionRow, ChannelOrder } from '../channel-adapter';
import { resolveStoreSkus } from './sku-mapping';
import { storeMoney } from './store-order-fields';

export type StoreChangeAction = 'cancelled' | 'updated' | 'held' | 'flagged' | 'return';

export interface StoreChangeOutcome {
  readonly orderCode: string;
  readonly action: StoreChangeAction;
  readonly detail: string;
}

/** Cancel reason recorded on orders the store cancelled (created on first use). */
export const STORE_CANCEL_REASON = 'Cancelled on store';
export const STORE_CHANGE_ALERT = 'integration.store_order_changed';

const CANCELLABLE: readonly SoStatus[] = ['Open', 'Shortage', 'Ready to Pick', 'On Hold'];
const HOLDABLE: readonly SoStatus[] = [
  'Open',
  'Shortage',
  'Ready to Pick',
  'Ready to Sort',
  'Ready to Pack',
  'Ready to Load',
  'Ready to Ship',
];
const LINE_EDITABLE: readonly SoStatus[] = ['Open', 'Shortage', 'On Hold'];
const SHIPPED: readonly SoStatus[] = ['Shipped', 'Partially Shipped', 'Delivered'];

/** Every shipment order (deleted ones included) downloaded for this store order number. */
export async function ordersForStoreOrder(
  db: AppDb,
  c: ChannelConnectionRow,
  storeOrderNumber: string,
): Promise<OrderRow[]> {
  const so = s.shipmentOrders;
  return await db
    .select()
    .from(so)
    .where(
      and(
        eq(so.storeOrderNumber, storeOrderNumber),
        sql`(${so.channelConnectionId} = ${c.id} OR (${so.channelConnectionId} IS NULL AND ${so.storeName} = ${c.storeName}))`,
      ),
    )
    .orderBy(so.createdAt);
}

interface SyncInput {
  readonly ctx: DomainCtx;
  readonly connection: ChannelConnectionRow;
  /** Store name for messages, e.g. "Shopify". */
  readonly storeLabel: string;
  readonly order: ChannelOrder;
  readonly matches: readonly OrderRow[];
}

/** Applies a store cancellation or edit to the downloaded orders. Empty when nothing changed. */
export async function syncStoreOrderChanges(tx: AppDb, input: SyncInput): Promise<StoreChangeOutcome[]> {
  // Re-read inside the write transaction so status and row version are current.
  const ids = input.matches.map((m) => m.id);
  const fresh =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(s.shipmentOrders)
          .where(inArray(s.shipmentOrders.id, ids))
          .orderBy(s.shipmentOrders.createdAt);
  const live = fresh.filter((m) => !m.deletedAt && m.status !== 'Cancelled');
  if (live.length === 0) return [];
  const changes = input.order.cancelledAt
    ? await applyCancellation(tx, input, live, input.order.cancelledAt)
    : await applyEdits(tx, input, live);
  return [...changes, ...(await applyRefunds(tx, input, live))];
}

/* -------------------------------------------------------------- cancellation */

async function applyCancellation(
  tx: AppDb,
  input: SyncInput,
  live: readonly OrderRow[],
  cancelledAt: string,
): Promise<StoreChangeOutcome[]> {
  const { order: o, storeLabel } = input;
  const what = `Cancelled in ${storeLabel} at ${cancelledAt}`;
  const context = [`store order ${o.number}`, o.cancelReason ? `reason: ${o.cancelReason}` : null]
    .filter(Boolean)
    .join(', ');
  const out: StoreChangeOutcome[] = [];
  for (const order of live) {
    if (await alreadyNoted(tx, order.id, what)) continue;
    if (CANCELLABLE.includes(order.status) && !order.jobId && !order.isMerged && !order.mergedIntoOrderId) {
      const res = await cancelOrders(tx, input.ctx, {
        ids: [order.id],
        reasonId: await storeCancelReasonId(tx),
      });
      if (res.succeeded.length > 0) {
        const detail = `${what} (${context}).`;
        await recordCancelNotes(tx, input.ctx, [order.id], detail);
        out.push({ orderCode: order.code, action: 'cancelled', detail });
        continue;
      }
    }
    out.push(
      await holdOrFlag(tx, input, order, {
        summary: `${what} (${context})`,
        held: `The order was ${order.status}, so KitStak put it on hold instead of cancelling it. Cancel it, or release it if it should still ship.`,
        flagged: SHIPPED.includes(order.status)
          ? `The order is already ${order.status}, so KitStak did not change it. Check whether a return or refund is needed.`
          : `The order is ${order.status}, so KitStak did not change it. Stop it before it ships.`,
      }),
    );
  }
  return out;
}

async function storeCancelReasonId(tx: AppDb): Promise<string> {
  const lv = s.lookupValues;
  const where = and(
    eq(lv.type, 'so_cancel_reason'),
    eq(lv.name, STORE_CANCEL_REASON),
    isNull(lv.clientId),
    isNull(lv.warehouseId),
  );
  const found = (await tx.select({ id: lv.id }).from(lv).where(where).limit(1))[0];
  if (found) return found.id;
  return (
    await tx
      .insert(lv)
      .values({ type: 'so_cancel_reason', name: STORE_CANCEL_REASON, sortOrder: 999 })
      .returning({ id: lv.id })
  )[0].id;
}

/* --------------------------------------------------------------------- edits */

interface LineChange {
  readonly productId: string;
  readonly sku: string;
  readonly from: number;
  readonly to: number;
  readonly unitPrice: number;
}

async function applyEdits(
  tx: AppDb,
  input: SyncInput,
  live: readonly OrderRow[],
): Promise<StoreChangeOutcome[]> {
  // Once anything shipped, store and WMS quantities legitimately differ (fulfillments, splits).
  if (live.some((m) => SHIPPED.includes(m.status))) return [];
  const lines = await tx
    .select()
    .from(s.orderLines)
    .where(
      inArray(
        s.orderLines.orderId,
        live.map((m) => m.id),
      ),
    );
  if (lines.some((l) => l.shippedQuantity > 0 || l.kitProductId)) return [];
  const changes = await lineChanges(tx, input, lines);
  if (changes.length === 0) return await notePriceEdit(tx, input, live);
  const { order: o, storeLabel } = input;
  const summary = `${storeLabel} order ${o.number} was edited: ${changes
    .map((ch) => `${ch.sku} ${ch.from} to ${ch.to}`)
    .join(', ')}`;
  const [only] = live;
  if (live.length === 1 && only && canReplaceLines(only, lines, changes)) {
    if (await alreadyNoted(tx, only.id, summary)) return [];
    await replaceWithStoreLines(tx, input.ctx, input.order, only, lines, changes);
    const detail = `${summary}. KitStak updated the lines and totals.`;
    await logOrderComment(tx, input.ctx, {
      orderId: only.id,
      code: only.code,
      field: 'storeEdit',
      label: 'Store Edit',
      value: summary,
      message: detail,
    });
    await addNote(tx, input.ctx, only.id, detail);
    return [{ orderCode: only.code, action: 'updated', detail }];
  }
  const out: StoreChangeOutcome[] = [];
  for (const order of live) {
    if (await alreadyNoted(tx, order.id, summary)) continue;
    out.push(
      await holdOrFlag(tx, input, order, {
        summary,
        held: `The order was ${order.status}, so KitStak put it on hold instead of changing its lines. Update the lines, then release it.`,
        flagged: `The order is ${order.status}, so KitStak did not change it. Check the quantities before it ships.`,
      }),
    );
  }
  return out;
}

/**
 * Price-only edit (same quantities, new item subtotal, e.g. a discount added): what ships does not
 * change, so the order keeps moving. It gets a note and a change log entry, and admins are alerted
 * so invoices or customs values can be checked. Once per change.
 */
async function notePriceEdit(
  tx: AppDb,
  input: SyncInput,
  live: readonly OrderRow[],
): Promise<StoreChangeOutcome[]> {
  const edit = input.order.priceEdit;
  if (!edit) return [];
  const { order: o, storeLabel } = input;
  const summary = `${storeLabel} order ${o.number} price changed: item subtotal ${money(edit.from)} to ${money(edit.to)}`;
  const out: StoreChangeOutcome[] = [];
  for (const order of live) {
    if (await alreadyNoted(tx, order.id, summary)) continue;
    const detail = `${summary}. Quantities did not change, so KitStak did not change the order. Check prices on invoices or customs forms.`;
    await logOrderComment(tx, input.ctx, {
      orderId: order.id,
      code: order.code,
      field: 'storeEdit',
      label: 'Store Edit',
      value: summary,
      message: detail,
    });
    await addNote(tx, input.ctx, order.id, detail);
    await alert(tx, order, `${order.code}: ${storeLabel} order price changed`, detail);
    out.push({ orderCode: order.code, action: 'flagged', detail });
  }
  return out;
}

const money = (n: number): string => n.toFixed(2);

/** Store open quantity vs WMS quantity per product. SKUs that were never imported are ignored. */
async function lineChanges(
  tx: AppDb,
  input: SyncInput,
  lines: readonly OrderLineRow[],
): Promise<LineChange[]> {
  const have = new Map<string, { qty: number; unitPrice: number }>();
  for (const l of lines) {
    const prev = have.get(l.productId);
    have.set(l.productId, {
      qty: (prev?.qty ?? 0) + l.quantity - l.cancelledQuantity,
      unitPrice: prev?.unitPrice ?? l.unitPrice,
    });
  }
  const want = new Map<string, { qty: number; unitPrice: number; sku: string }>();
  const storeLines = input.order.lines.filter((l) => l.requiresShipping && l.sku && !l.isCustom);
  // Same store SKU to product rule as the import, SKU mapping included (F-64).
  const matches = await resolveStoreSkus(
    tx,
    input.connection,
    storeLines.map((l) => l.sku as string),
  );
  const p = s.products;
  for (const l of storeLines) {
    const productId = matches.get(l.sku as string)?.productId;
    if (!productId) continue;
    const prev = want.get(productId);
    want.set(productId, {
      qty: (prev?.qty ?? 0) + Math.max(0, l.quantity - l.fulfilledQuantity),
      unitPrice: prev?.unitPrice ?? l.price,
      sku: l.sku as string,
    });
  }
  const missingSkus = [...have.keys()].filter((id) => !want.has(id));
  const skuOf = new Map(
    missingSkus.length === 0
      ? []
      : (await tx.select({ id: p.id, sku: p.sku }).from(p).where(inArray(p.id, missingSkus))).map(
          (x) => [x.id, x.sku] as const,
        ),
  );
  const changes: LineChange[] = [];
  for (const productId of new Set([...have.keys(), ...want.keys()])) {
    const from = have.get(productId)?.qty ?? 0;
    const to = want.get(productId)?.qty ?? 0;
    if (from === to) continue;
    changes.push({
      productId,
      sku: want.get(productId)?.sku ?? skuOf.get(productId) ?? productId,
      from,
      to,
      unitPrice: have.get(productId)?.unitPrice ?? want.get(productId)?.unitPrice ?? 0,
    });
  }
  return changes.sort((a, b) => a.sku.localeCompare(b.sku));
}

/** Lines can be rewritten only before allocation, outside jobs and merges, one line per product. */
function canReplaceLines(
  order: OrderRow,
  lines: readonly OrderLineRow[],
  changes: readonly LineChange[],
): boolean {
  if (!LINE_EDITABLE.includes(order.status) || order.jobId || order.isMerged || order.mergedIntoOrderId)
    return false;
  if (lines.some((l) => l.allocatedQuantity > 0 || l.pickedQuantity > 0 || l.cancelledQuantity > 0))
    return false;
  const products = lines.map((l) => l.productId);
  if (new Set(products).size !== products.length) return false;
  const remaining = new Map(lines.map((l) => [l.productId, l.quantity]));
  for (const ch of changes) remaining.set(ch.productId, ch.to);
  return [...remaining.values()].some((q) => q > 0);
}

async function replaceWithStoreLines(
  tx: AppDb,
  ctx: DomainCtx,
  storeOrder: ChannelOrder,
  order: OrderRow,
  lines: readonly OrderLineRow[],
  changes: readonly LineChange[],
): Promise<void> {
  const target = new Map(changes.map((ch) => [ch.productId, ch]));
  const kept = lines.flatMap((l) => {
    const quantity = target.get(l.productId)?.to ?? l.quantity;
    return quantity > 0
      ? [
          {
            id: l.id,
            productId: l.productId,
            quantity,
            unitPrice: l.unitPrice,
            packType: l.packType,
            lotNumber: l.lotNumber,
            expiryDate: l.expiryDate,
            productionDate: l.productionDate,
            damageReason: l.damageReason,
            pinnedLocationId: l.pinnedLocationId,
            pinnedLpId: l.pinnedLpId,
            lineNote1: l.lineNote1,
            lineNote2: l.lineNote2,
            lineNote3: l.lineNote3,
          },
        ]
      : [];
  });
  const existing = new Set(lines.map((l) => l.productId));
  const added = changes
    .filter((ch) => !existing.has(ch.productId) && ch.to > 0)
    .map((ch) => ({ productId: ch.productId, quantity: ch.to, unitPrice: ch.unitPrice }));
  // Store shipping, discount and tax move with the edit too, so the total still matches (F-50).
  await updateOrder(tx, ctx, {
    id: order.id,
    version: order.version,
    lines: [...kept, ...added],
    patch: storeMoney(storeOrder),
  });
}

/* ------------------------------------------------------------------- refunds */

/** Marker that makes a store refund handled once (in the order note and the RMA note). */
export function refundMarker(storeLabel: string, refundId: string): string {
  return `${storeLabel} refund #${refundId}`;
}

/**
 * Refunds on shipped units (F-49). Units the store restocked are coming back: they become an
 * expected return, a Pending RMA on the shipped order (lines matched by SKU, up to what is still
 * returnable), so the return station can receive them and return billing starts. Units refunded
 * without restock, or that cannot be matched to a returnable line, are noted on the order and
 * admins are alerted. Orders that have not shipped are left to the cancellation and edit rules.
 * One outcome per refund and order; a refund already noted is skipped.
 */
async function applyRefunds(
  tx: AppDb,
  input: SyncInput,
  live: readonly OrderRow[],
): Promise<StoreChangeOutcome[]> {
  const refunds = input.order.refunds ?? [];
  const shipped = live.filter((m) => SHIPPED.includes(m.status));
  if (refunds.length === 0 || shipped.length === 0) return [];
  const { order: o, storeLabel } = input;
  const skus = refunds.flatMap((r) => r.lines.flatMap((l) => (l.sku ? [l.sku] : [])));
  const products = await resolveStoreSkus(tx, input.connection, skus);
  const out: StoreChangeOutcome[] = [];
  for (const refund of refunds) {
    const marker = refundMarker(storeLabel, refund.id);
    let handled = false;
    for (const m of shipped) handled = handled || (await alreadyNoted(tx, m.id, marker));
    if (handled) continue;
    const [first] = shipped;
    if (!first) continue;
    // Restocked units per shipped order: order line id and quantity.
    const returns = new Map<string, { order: OrderRow; lines: Map<string, number>; text: string[] }>();
    const notReturned: string[] = [];
    const scopes = new Map<string, Awaited<ReturnType<typeof shippableOrder>>>();
    for (const l of refund.lines) {
      const label = `${l.sku ?? l.title} x ${l.quantity}`;
      const productId = l.sku ? products.get(l.sku)?.productId : undefined;
      if (!l.restock || !productId) {
        notReturned.push(l.restock ? `${label} (not on the order)` : `${label} (no restock)`);
        continue;
      }
      let left = l.quantity;
      for (const m of shipped) {
        if (left <= 0) break;
        const so = scopes.get(m.id) ?? (await shippableOrder(tx, scopeOf(m), m.id));
        scopes.set(m.id, so);
        const entry = returns.get(m.id) ?? { order: m, lines: new Map<string, number>(), text: [] };
        for (const line of so.lines) {
          if (left <= 0) break;
          if (line.productId !== productId || line.isNonReturnable) continue;
          const taken = entry.lines.get(line.orderLineId) ?? 0;
          const qty = Math.min(left, line.returnable - taken);
          if (qty <= 0) continue;
          entry.lines.set(line.orderLineId, taken + qty);
          entry.text.push(`${line.sku} x ${qty}`);
          left -= qty;
        }
        if (entry.lines.size > 0) returns.set(m.id, entry);
      }
      if (left > 0) notReturned.push(`${l.sku} x ${left} (nothing left to return on the order)`);
    }
    const when = refund.createdAt ? ` at ${refund.createdAt}` : '';
    const summary = `${storeLabel} order ${o.number} was refunded after shipping${when} (${marker})`;
    for (const entry of returns.values()) {
      const m = entry.order;
      const rma = await insertRma(
        tx,
        { ...input.ctx, scope: scopeOf(m) },
        {
          shipmentOrderId: m.id,
          lines: [...entry.lines].map(([orderLineId, quantity]) => ({ orderLineId, quantity })),
          note: [`Expected return: ${summary}.`, refund.note].filter(Boolean).join('\n').slice(0, 1000),
        },
        { system: true },
      );
      const detail = `${summary}. The store restocked ${entry.text.join(', ')}, so KitStak created ${rma.rmaCode} for the expected return. Receive it at the return station when it arrives.`;
      await addNote(tx, input.ctx, m.id, detail);
      await logOrderComment(tx, input.ctx, {
        orderId: m.id,
        code: m.code,
        field: 'storeRefund',
        label: 'Store Refund',
        value: `${marker}: ${rma.rmaCode}`,
        message: detail,
      });
      await alert(tx, m, `${m.code}: ${storeLabel} refund, return ${rma.rmaCode} expected`, detail);
      out.push({ orderCode: m.code, action: 'return', detail });
    }
    if (notReturned.length > 0 || returns.size === 0) {
      const m = [...returns.values()][0]?.order ?? first;
      const detail = `${summary}. ${notReturned.length > 0 ? `Not expected back: ${notReturned.join(', ')}.` : 'No refunded units are expected back.'} Check whether the customer keeps the items or a return is needed.`;
      await addNote(tx, input.ctx, m.id, detail);
      if (returns.size === 0) {
        await logOrderComment(tx, input.ctx, {
          orderId: m.id,
          code: m.code,
          field: 'storeRefund',
          label: 'Store Refund',
          value: marker,
          message: detail,
        });
        await alert(tx, m, `${m.code} needs review: ${storeLabel} refund after shipping`, detail);
        out.push({ orderCode: m.code, action: 'flagged', detail });
      }
    }
  }
  return out;
}

/** The order's own warehouse and client: the scope the integration acts in for this order. */
const scopeOf = (m: OrderRow): Scope => ({ warehouseIds: [m.warehouseId], clientIds: [m.clientId] });

/* ------------------------------------------------------------ review helpers */

async function holdOrFlag(
  tx: AppDb,
  input: SyncInput,
  order: OrderRow,
  text: { readonly summary: string; readonly held: string; readonly flagged: string },
): Promise<StoreChangeOutcome> {
  if (HOLDABLE.includes(order.status)) {
    const res = await holdOrders(tx, input.ctx, { ids: [order.id] });
    if (res.succeeded.length > 0) {
      const detail = `${text.summary}. ${text.held}`;
      await recordHoldReasons(tx, input.ctx, [order.id], detail);
      await alert(tx, order, `${order.code} put on hold: ${input.storeLabel} order changed`, detail);
      return { orderCode: order.code, action: 'held', detail };
    }
  }
  const detail = `${text.summary}. ${text.flagged}`;
  await logOrderComment(tx, input.ctx, {
    orderId: order.id,
    code: order.code,
    field: 'storeChange',
    label: 'Store Change',
    value: text.summary,
    message: detail,
  });
  await addNote(tx, input.ctx, order.id, detail);
  await alert(tx, order, `${order.code} needs review: ${input.storeLabel} order changed`, detail);
  return { orderCode: order.code, action: 'flagged', detail };
}

async function addNote(tx: AppDb, ctx: DomainCtx, orderId: string, body: string): Promise<void> {
  await tx
    .insert(s.entityNotes)
    .values({ entityType: 'shipment_order', entityId: orderId, body, userId: ctx.userId });
}

/** True when a note on the order already carries this change (it was handled on an earlier run). */
async function alreadyNoted(tx: AppDb, orderId: string, marker: string): Promise<boolean> {
  const n = s.entityNotes;
  return Boolean(
    (
      await tx
        .select({ id: n.id })
        .from(n)
        .where(
          and(
            eq(n.entityType, 'shipment_order'),
            eq(n.entityId, orderId),
            sql`strpos(${n.body}, ${marker}) > 0`,
          ),
        )
        .limit(1)
    )[0],
  );
}

async function alert(tx: AppDb, order: OrderRow, title: string, body: string): Promise<void> {
  await notify(
    tx,
    { roleKey: 'admin' },
    {
      kind: STORE_CHANGE_ALERT,
      severity: 'warning',
      title: title.slice(0, 200),
      body: body.slice(0, 2000),
      href: `/orders/${encodeURIComponent(order.code)}`,
    },
  );
}
