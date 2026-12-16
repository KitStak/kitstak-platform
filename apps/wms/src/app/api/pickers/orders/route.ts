/** `GET /api/pickers/orders?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: 'fulfillment.shipment_orders.view',
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(db, 'orders', auth.viewScope, query, Object.fromEntries(searchParams.entries())),
});
