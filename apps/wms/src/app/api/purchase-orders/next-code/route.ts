/**
 * `GET /api/purchase-orders/next-code`: `{ code }`, the next automatic PO number the create wizard
 * fills in (used up only when a PO is saved with it). `code` is null when Settings › Auto code
 * generation keeps PO numbers manual.
 */
import { defineRoute } from '@/server/api/define-route';
import { nextPurchaseOrderCode } from '@/server/repositories/purchase-orders-commands';

export const GET = defineRoute({
  permission: ['inventory.purchase_orders.create'],
  handler: async ({ db }) => ({ code: await nextPurchaseOrderCode(db) }),
});
