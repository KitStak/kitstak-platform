/** `GET /api/pickers/products?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { PRODUCT_READ_PERMISSIONS } from '@/lib/grid-defs/products/permissions';
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: PRODUCT_READ_PERMISSIONS,
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(db, 'products', auth.viewScope, query, Object.fromEntries(searchParams.entries())),
});
