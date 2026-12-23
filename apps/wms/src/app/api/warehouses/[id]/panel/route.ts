/** `GET /api/warehouses/[id]/panel`: the facility panel (UX-09), sections resolved on the server per person. */
import { defineRoute } from '@/server/api/define-route';
import { facilityPanel } from '@/server/entity-panel/panels';
import { idParamsSchema } from '@/server/repositories/platform-common';

export const GET = defineRoute({
  permission: ['settings.warehouse.view', 'inventory.inventory_by_location.view'],
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => await facilityPanel(db, auth, params.id),
});
