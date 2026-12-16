/** `GET /api/pickers/vendors?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { VENDOR_VIEW_PERMISSIONS } from '@/lib/grid-defs/receiving/vendors';
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: VENDOR_VIEW_PERMISSIONS,
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(db, 'vendors', auth.viewScope, query, Object.fromEntries(searchParams.entries())),
});
