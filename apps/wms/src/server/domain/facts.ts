/**
 * Fact builders for rule evaluation (orders, inventory buckets) plus a generic
 * multi-key comparator for `OrderByClause[]` (nulls always sort last).
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { OrderByClause } from '@/lib/domain-types';
import { CUSTOM_FIELD_SLOTS } from '@/lib/enums';
import * as schema from '@/server/db/schema';
import { chunked } from '@/server/db/sql';
import type { FactValue, Facts } from './conditions';
import type { InventoryRow } from './ledger/bucket';
import type { LocationRow } from './ledger/rules';
import type { Tx } from './types';

export type OrderRow = typeof schema.shipmentOrders.$inferSelect;
export type OrderLineRow = typeof schema.orderLines.$inferSelect;

interface OrderFactLookups {
  readonly products: ReadonlyMap<string, typeof schema.products.$inferSelect>;
  readonly tagNames: ReadonlyMap<string, readonly string[]>;
  /** `<product id>|<pack type>` of the packs that ship in their own box. */
  readonly ownBox: ReadonlySet<string>;
  /** Active shipping labels per order. */
  readonly labels: ReadonlyMap<string, number>;
}

/** Facts for order conditions (allocation rules, workflows, job types, wave filters). */
export async function orderFacts(tx: Tx, order: OrderRow, lines?: readonly OrderLineRow[]): Promise<Facts> {
  const orderLines =
    lines ?? (await tx.select().from(schema.orderLines).where(eq(schema.orderLines.orderId, order.id)));
  return (await ordersFacts(tx, [{ order, lines: orderLines }]))[0] as Facts;
}

/**
 * `orderFacts` of many orders, in the order given. It makes the same few reads for every 1,000
 * orders, not a few for each order: a wave over thousands of orders must fit in one transaction (F-232).
 */
export async function ordersFacts(
  tx: Tx,
  entries: readonly { readonly order: OrderRow; readonly lines: readonly OrderLineRow[] }[],
): Promise<Facts[]> {
  const products = new Map<string, typeof schema.products.$inferSelect>();
  const ownBox = new Set<string>();
  const ppt = schema.productPackTypes;
  const productIds = entries.flatMap((e) => placedLines(e.lines).map((l) => l.productId));
  for (const ids of chunked([...new Set(productIds)])) {
    for (const p of await tx.select().from(schema.products).where(inArray(schema.products.id, ids)))
      products.set(p.id, p);
    for (const p of await tx
      .select({ productId: ppt.productId, packType: ppt.packType })
      .from(ppt)
      .where(and(inArray(ppt.productId, ids), eq(ppt.useOwnBox, true))))
      ownBox.add(`${p.productId}|${p.packType}`);
  }
  const tagNames = new Map<string, string[]>();
  const labels = new Map<string, number>();
  for (const ids of chunked(entries.map((e) => e.order.id))) {
    for (const t of await tx
      .select({ orderId: schema.entityTags.entityId, name: schema.tags.name })
      .from(schema.entityTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.entityTags.tagId))
      .where(
        and(eq(schema.entityTags.entityType, 'shipment_order'), inArray(schema.entityTags.entityId, ids)),
      ))
      tagNames.set(t.orderId, [...(tagNames.get(t.orderId) ?? []), t.name]);
    for (const s of await tx
      .select({ orderId: schema.shipments.orderId })
      .from(schema.shipments)
      .where(
        and(
          inArray(schema.shipments.orderId, ids),
          eq(schema.shipments.labelType, 'Shipping Label'),
          eq(schema.shipments.labelStatus, 'Active'),
        ),
      ))
      if (s.orderId) labels.set(s.orderId, (labels.get(s.orderId) ?? 0) + 1);
  }
  const lookups = { products, tagNames, ownBox, labels };
  return entries.map((e) => buildOrderFacts(e.order, e.lines, lookups));
}

/** Facts describe the order as placed: component lines exploded from a Kit to Order line are left out. */
const placedLines = (lines: readonly OrderLineRow[]): OrderLineRow[] =>
  lines.filter((l) => !l.kitParentLineId);

function buildOrderFacts(order: OrderRow, lines: readonly OrderLineRow[], lookups: OrderFactLookups): Facts {
  const orderLines = placedLines(lines);
  const products = [...new Set(orderLines.map((l) => l.productId))].flatMap(
    (id) => lookups.products.get(id) ?? [],
  );
  const tagNames = [...(lookups.tagNames.get(order.id) ?? [])];
  const active = orderLines.filter((l) => l.quantity - l.cancelledQuantity > 0);
  const units = active.reduce((s, l) => s + l.quantity - l.cancelledQuantity, 0);
  const custom = Object.fromEntries(
    Object.entries(order.customFields ?? {}).map(([k, v]) => [`customField.${k}`, v ?? null]),
  );
  return {
    ...custom,
    client: order.clientId,
    clientId: order.clientId,
    warehouse: order.warehouseId,
    warehouseId: order.warehouseId,
    code: order.code,
    status: order.status,
    orderType: order.orderTypeId ?? order.orderType,
    channel: order.channel,
    priority: order.priority,
    fraud: order.fraud,
    store: order.storeName,
    storeName: order.storeName,
    carrier: order.carrier,
    shipmentMethod: order.shippingService,
    carrierServiceId: order.carrierServiceId,
    country: order.shipCountry,
    state: order.shipState,
    city: order.shipCity,
    zip: order.shipZip,
    sku: products.map((p) => p.sku),
    productGroup: products.map((p) => p.productGroupId),
    productType: products.map((p) => p.productTypeId),
    productPackType: active.map((l) => l.packType),
    orderTag: tagNames,
    orderQuantity: units,
    lineCount: active.length,
    orderPrice: order.salesPriceCents == null ? order.salesPrice : order.salesPriceCents / 100,
    carrierRate: order.rate,
    isBackOrder: order.isBackOrder,
    isGift: order.isGift,
    isOversized: products.some((p) => p.isOversized),
    isPrime: order.isPrime,
    retailer: order.retailerId,
    shipmentPackage: order.shipmentPackageId,
    orderDate: order.orderDate,
    shipmentOrderDate: order.orderDate,
    expectedShipmentDate: order.expectedShipDate,
    plannedShipmentDate: order.scheduledShipmentDate,
    customerName: order.customerName,
    addressType: order.addressType,
    shipAddress: order.shipAddress,
    shipAddress2: order.shipAddress2,
    addressLine1: order.shipAddress,
    addressLine2: order.shipAddress2,
    customerEmail: order.customerEmail,
    storeOrderNumber: order.storeOrderNumber,
    ...cartonFacts(order, active, lookups),
  };
}

/**
 * Logiwa "Is Partial", "Precartonization Type" and "Number of Boxes" (M12, additive):
 * - isPartial: some of the order is already allocated or shipped while the rest is still open.
 * - precartonizationType: a workflow/user pre-selected box (Shipment Package), every SKU ships in
 *   its own box (Own Box), only some do (Mixed), else None.
 * - numberOfBoxes: active shipping labels when the order has any; else the estimate
 *   own-box units + one shared box for the remaining units.
 */
function cartonFacts(order: OrderRow, active: readonly OrderLineRow[], lookups: OrderFactLookups): Facts {
  const open = (l: OrderLineRow) => l.quantity - l.cancelledQuantity;
  const progressed = active.reduce((s, l) => s + Math.max(l.allocatedQuantity, l.shippedQuantity), 0);
  const units = active.reduce((s, l) => s + open(l), 0);
  const isPartial = order.status === 'Partially Shipped' || (progressed > 0 && progressed < units);
  const ownUnits = active
    .filter((l) => lookups.ownBox.has(`${l.productId}|${l.packType}`))
    .reduce((s, l) => s + open(l), 0);
  const precartonizationType = order.shipmentPackageId
    ? 'Shipment Package'
    : ownUnits === 0
      ? 'None'
      : ownUnits === units
        ? 'Own Box'
        : 'Mixed';
  const labels = lookups.labels.get(order.id) ?? 0;
  const numberOfBoxes = labels > 0 ? labels : units === 0 ? 0 : ownUnits + (units - ownUnits > 0 ? 1 : 0);
  return { isPartial, precartonizationType, numberOfBoxes };
}

/** Facts for allocation inventory conditions / putaway location filters. */
export function bucketFacts(bucket: InventoryRow, location: LocationRow, lpNumber: string | null): Facts {
  return {
    locationGroup: location.locationGroupId,
    locationZone: location.locationZoneId,
    zone: location.zone,
    areaType: location.areaType,
    isPreventInventorySync: location.preventInventorySync,
    isPreventAllocation: location.preventAllocation,
    isAllowOnlyDamaged: location.onlyDamaged,
    isPreventMultiClient: location.singleClient,
    assignedClient: location.dedicatedClientId,
    abcCode: location.abcCode,
    replenishmentType: location.replenishmentType,
    // A pick face: a Picking area location or a replenishment target (F-81).
    isPickFace: location.areaType === 'Picking' || location.replenishmentType === 'Target',
    locationType: location.locationType,
    level: location.level,
    column: location.column,
    aisle: location.aisle,
    location: location.code,
    walkingPathPriority: location.walkingPathPriority,
    lpNumber,
    inventoryDamageReason: bucket.damageReason,
    inventoryLotBatchNumber: bucket.lotNumber,
    inventoryExpiryDate: bucket.expiryDate,
    inventoryPackType: bucket.packType,
    inventoryUomPackType: bucket.packType,
    inventoryProductionDate: bucket.productionDate,
    inventoryReceivingDate: bucket.receivedAt,
    lotBatchNumber: bucket.lotNumber,
    expiryDate: bucket.expiryDate,
    productionDate: bucket.productionDate,
    receivingDate: bucket.receivedAt,
    freeInventory: bucket.onHand - bucket.allocated,
    client: bucket.clientId,
    // Location custom-field slots (allocation inventory conditions, Logiwa "Location Custom Field …").
    ...Object.fromEntries(
      CUSTOM_FIELD_SLOTS.map((slot) => [
        `locationCustomField.${slot}`,
        location.customFields?.[slot] ?? null,
      ]),
    ),
  };
}

function cmp(a: FactValue, b: FactValue): number {
  const an = a === null || a === undefined || a === '';
  const bn = b === null || b === undefined || b === '';
  if (an || bn) return an === bn ? 0 : an ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** Sorts items by `orderBy` facts; stable, nulls last regardless of direction. */
export function sortByClauses<T>(
  items: readonly T[],
  clauses: readonly OrderByClause[],
  factsOf: (item: T) => Facts,
): T[] {
  const withFacts = items.map((item, index) => ({ item, index, facts: factsOf(item) }));
  withFacts.sort((x, y) => {
    for (const c of clauses) {
      const a = x.facts[c.field];
      const b = y.facts[c.field];
      const aNull = a === null || a === undefined || a === '';
      const bNull = b === null || b === undefined || b === '';
      if (aNull !== bNull) return aNull ? 1 : -1;
      const r = cmp(a, b);
      if (r !== 0) return c.dir === 'desc' ? -r : r;
    }
    return x.index - y.index;
  });
  return withFacts.map((w) => w.item);
}
