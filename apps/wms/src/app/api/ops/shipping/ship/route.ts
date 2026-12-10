/** `POST /api/ops/shipping/ship` `{ ids, shipDate?, requireLabel? }` — ships orders; per-id bulk result. */
import { defineRoute } from '@/server/api/define-route';
import { shipping } from '@/server/domain';
import { domainCtx } from '@/server/repositories/platform-common';
import { SHIPPING_PERMISSIONS, shipOrdersSchema } from '@/server/repositories/platform-ops';
import { notifyShipped } from '@/server/repositories/shipment-mail';

export const POST = defineRoute({
  permission: SHIPPING_PERMISSIONS.ship,
  body: shipOrdersSchema,
  handler: async ({ db, auth, actor, body }) => {
    const result = await shipping.shipOrders(db, domainCtx(actor, auth), {
      orderIds: body.ids,
      shipDate: body.shipDate,
      requireLabel: body.requireLabel,
    });
    // The customer's shipment email (F-22); its outcome is recorded on the shipments, never fails the ship.
    await notifyShipped(db, result.succeeded);
    return result;
  },
});
