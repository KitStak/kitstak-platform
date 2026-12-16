/** `GET /api/pickers/carrier-services?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { defineRoute } from '@/server/api/define-route';
import { pickerQuerySchema, runNamedPicker } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: [
    'integrations.carrier_monitoring.view',
    'fulfillment.shipment_orders.view',
    'fulfillment.carrier_shipment_details.view',
  ],
  query: pickerQuerySchema,
  handler: async ({ db, auth, query, searchParams }) =>
    await runNamedPicker(
      db,
      'carrier-services',
      auth.viewScope,
      query,
      Object.fromEntries(searchParams.entries()),
    ),
});
