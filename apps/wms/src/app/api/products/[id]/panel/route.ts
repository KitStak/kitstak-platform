/** `GET /api/products/[id]/panel`: the product panel (UX-09), sections resolved on the server per person. */
import { PRODUCT_READ_PERMISSIONS } from '@/lib/grid-defs/products/permissions';
import { defineRoute } from '@/server/api/define-route';
import { productPanel } from '@/server/entity-panel/panels';
import { idParamsSchema } from '@/server/repositories/platform-common';

export const GET = defineRoute({
  permission: PRODUCT_READ_PERMISSIONS,
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => await productPanel(db, auth, params.id),
});
