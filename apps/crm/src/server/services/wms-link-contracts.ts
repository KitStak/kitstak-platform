/**
 * "Linked WMS client" contracts: Zod input schemas + DTO types shared by the WMS link
 * service, the `/api/v1/crm/wms/**` + `/api/v1/crm/accounts/[itemId]/wms-link` routes and
 * the client (`src/features/crm`). Client-safe: zod + types only.
 */
import { z } from 'zod';

export const coreCustomersQuerySchema = z.object({
  /** Matches customer name or code (case-insensitive substring). */
  search: z.string().trim().max(200).optional(),
});
export type CoreCustomersQuery = z.infer<typeof coreCustomersQuerySchema>;

/** `coreCustomerId: null` removes the link. */
export const setCustomerLinkSchema = z.object({ coreCustomerId: z.uuid().nullable() });
export type SetCustomerLinkInput = z.infer<typeof setCustomerLinkSchema>;

/** A `core.customers` row as the CRM shows it (shared WMS client registry). */
export interface CoreCustomerDto {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}

/**
 * Small operational peek for a linked client, read from the WMS tables in the shared
 * Postgres (`wms.shipment_orders` / `wms.inventory`). Null when the WMS schema is not
 * deployed alongside the CRM — the card then stays identity-only (fail-soft).
 */
export interface WmsOpsPeekDto {
  /** Shipment orders not yet shipped, delivered or cancelled. */
  readonly openOrders: number;
  /** Units on hand across warehouses. */
  readonly onHandUnits: number;
}

/** The WMS client linked to an account board item (null when unlinked). */
export interface WmsLinkDto {
  readonly customer: CoreCustomerDto | null;
  readonly ops: WmsOpsPeekDto | null;
}

// ---------------------------------------------------------------------------------------------
// Warehouse activity (fix list F-65): the linked client's recent outbound orders and shipments,
// shown read only in the Activity of a deal or an account. Built by services/wms-activity.ts.
// ---------------------------------------------------------------------------------------------

/** Why there is no warehouse activity to show. */
export type WmsActivityReason = 'not_applicable' | 'not_licensed' | 'not_installed' | 'not_linked';

export interface WmsTrackingDto {
  readonly number: string;
  /** Public carrier tracking page, when the carrier is one the WMS knows. */
  readonly url: string | null;
}

/** One active shipping label (package) of an order: `label_type` 'Shipping Label', `label_status` 'Active'. */
export interface WmsShipmentDto {
  readonly id: string;
  readonly carrier: string;
  readonly service: string | null;
  readonly tracking: WmsTrackingDto;
  /**
   * What the carrier charged the warehouse for the label (WMS `shipments.rate`, before any
   * markup; never `shipping_cost` or `other_cost`). Null when the warehouse does not pay for the
   * shipping (billed to the recipient, a third party or collect). The key is ABSENT when the
   * caller may not see carrier cost in the WMS (services/wms-activity.ts `canSeeCarrierCost`).
   */
  readonly labelCost?: number | null;
  readonly currency: string;
  readonly labelCreatedAt: string;
  readonly shippedAt: string | null;
  readonly deliveredAt: string | null;
}

/** One outbound (shipment) order of the linked client. */
export interface WmsOrderActivityDto {
  readonly confirmedAt?: string;
  readonly id: string;
  /** WMS order number, e.g. SO000006. */
  readonly code: string;
  /** Opens the order in the WMS. */
  readonly url: string;
  readonly channel: string | null;
  readonly storeName: string | null;
  /** Order number in the store (Shopify "#1001"), when the order came from one. */
  readonly storeOrderNumber: string | null;
  readonly status: string;
  readonly createdAt: string;
  readonly shippedAt: string | null;
  readonly deliveredAt: string | null;
  readonly cancelledAt: string | null;
  /** The order's latest event (delivered, shipped, cancelled or created): its place on the timeline. */
  readonly at: string;
  readonly carrier: string | null;
  readonly service: string | null;
  readonly tracking: readonly WmsTrackingDto[];
  /**
   * Sum of the active shipping labels' carrier rate, only when the warehouse pays for the shipping
   * (`shipping_charges_billing_type` blank, Sender or Prepaid); null when the order has no label
   * or someone else pays. Mixed currencies or incomplete rates also give null.
   * The key is ABSENT when the caller may not see carrier cost.
   */
  readonly labelCost?: number | null;
  readonly currency: string;
  readonly shipments: readonly WmsShipmentDto[];
}

export interface WmsActivityDto {
  readonly available: boolean;
  readonly reason: WmsActivityReason | null;
  /** The linked WMS client, when there is one. */
  readonly client: CoreCustomerDto | null;
  /** Newest first. */
  readonly orders: readonly WmsOrderActivityDto[];
  /** The window read: orders with an event in the last `days` days, at most `limit` of them. */
  readonly days: number;
  readonly limit: number;
  /** More orders fell in the window than `limit`. */
  readonly truncated: boolean;
}
