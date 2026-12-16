/** `GET /api/pickers/locations?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: ['settings.locations.view', 'inventory.inventory_by_location.view'],
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(db, 'locations', auth.viewScope, query, Object.fromEntries(searchParams.entries())),
});
