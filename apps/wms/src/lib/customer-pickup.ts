/**
 * Customer pickup (will call), fix list F-06. PURE.
 *
 * A pickup order is a shipment order whose ship method is carrier "Customer pickup" with service
 * "Will call" (the same name as the Data Setup custom carrier "Customer Pickup"). It is allocated,
 * picked and packed like any order, then marked shipped (picked up) with no carrier label, so it
 * never reaches an End of Day carrier manifest.
 *
 * Billing: Shipment fees skip pickup orders unless the fee asks for them (Charge If
 * "SO - Is Customer Pickup"), and a VAS fee on a customer pickup VAS type bills each pickup order
 * automatically (see `billing-auto-activity.ts`). A VAS fee on a "Return additional item" type
 * bills every returned unit after a return's first one that is restocked.
 */

export const PICKUP_CARRIER = 'Customer pickup';
export const PICKUP_SERVICE = 'Will call';

/** Lowercase, punctuation to spaces, single spaces: "Will-Call" and "will  call" read the same. */
export function normName(v: string | null | undefined): string {
  return (v ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Carrier names (normalized) that mean the customer collects the order. */
export const PICKUP_CARRIER_NAMES: readonly string[] = ['customer pickup', 'customer pick up', 'will call'];
/** Service names (normalized) that mean the customer collects the order. */
export const PICKUP_SERVICE_NAMES: readonly string[] = ['will call'];

export function isCustomerPickup(order: {
  readonly carrier?: string | null;
  readonly shippingService?: string | null;
}): boolean {
  return (
    PICKUP_CARRIER_NAMES.includes(normName(order.carrier)) ||
    PICKUP_SERVICE_NAMES.includes(normName(order.shippingService))
  );
}

/**
 * SQL boolean for "this shipment order is a customer pickup", on an order aliased `alias`.
 * Mirrors `isCustomerPickup` (the names are fixed constants, never user input).
 */
export function pickupSqlText(alias: string): string {
  const norm = (col: string) =>
    `btrim(regexp_replace(lower(COALESCE(${alias}.${col}, '')), '[^a-z0-9]+', ' ', 'g'))`;
  const list = (names: readonly string[]) => names.map((n) => `'${n}'`).join(', ');
  return `(${norm('carrier')} IN (${list(PICKUP_CARRIER_NAMES)}) OR ${norm('shipping_service')} IN (${list(PICKUP_SERVICE_NAMES)}))`;
}

/** Label refusal for a pickup order. */
export const pickupLabelMessage = (code: string): string =>
  `Order ${code} is a customer pickup and needs no label. Ship it to mark it picked up.`;

/* ---------------- automatic VAS activity ---------------- */

export type AutoVasKind = 'customerPickup' | 'returnAdditionalItem';

/**
 * Which automatic activity a VAS type bills, read from its name: "Customer Pickup" (or will call)
 * bills each pickup order shipped; "Return Additional Item" bills each restocked return unit after
 * the return's first unit. Any other VAS type bills only the operations logged by hand.
 */
export function autoVasKind(vasTypeName: string | null | undefined): AutoVasKind | null {
  const n = normName(vasTypeName);
  if (!n) return null;
  if (/\breturn/.test(n) && /\badditional\b/.test(n)) return 'returnAdditionalItem';
  if (/\bcustomer pick ?up\b|\bwill call\b/.test(n)) return 'customerPickup';
  return null;
}

/**
 * Additional units in one restock: `prior` units of the return were received before it, `qty` are
 * restocked now. The return's first unit is covered by the return fee; every later unit is extra.
 */
export function additionalUnits(prior: number, qty: number): number {
  if (!(qty > 0)) return 0;
  return prior > 0 ? qty : Math.max(0, qty - 1);
}

/* ---------------- Shipment fees ---------------- */

/** Charge If field: true when the shipment order is a customer pickup. */
export const PICKUP_CHARGE_IF = 'isCustomerPickup';

/**
 * True when a Shipment fee's Charge If asks about pickups: a condition on "SO - Is Customer
 * Pickup", or a Carrier / Shipment Method condition that names the pickup carrier or service.
 * Shipment fees without one skip pickup orders: a pickup is not a carrier shipment.
 */
export function feeTakesPickups(
  conditions: readonly { readonly field: string; readonly value?: unknown }[] | null | undefined,
): boolean {
  return (conditions ?? []).some((c) => {
    if (c.field === PICKUP_CHARGE_IF) return true;
    const values = (Array.isArray(c.value) ? c.value : [c.value]).map((v) => normName(String(v ?? '')));
    if (c.field === 'carrier') return values.some((v) => PICKUP_CARRIER_NAMES.includes(v));
    if (c.field === 'shipmentMethod') return values.some((v) => PICKUP_SERVICE_NAMES.includes(v));
    return false;
  });
}
