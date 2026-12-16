/** `GET /api/pickers/lps?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: ['settings.lp_numbers.view', 'inventory.inventory_by_location.view'],
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(db, 'lps', auth.viewScope, query, Object.fromEntries(searchParams.entries())),
});
