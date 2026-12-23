/** `GET /api/vendors/[id]/panel`: the vendor panel (UX-09), sections resolved on the server per person. */
import { defineRoute } from '@/server/api/define-route';
import { vendorPanel } from '@/server/entity-panel/panels';
import { idParamsSchema } from '@/server/repositories/platform-common';

export const GET = defineRoute({
  permission: ['settings.vendors.view', 'inventory.purchase_orders.view'],
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => await vendorPanel(db, auth, params.id),
});
