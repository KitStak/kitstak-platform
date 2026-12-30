/** `GET /api/purchase-orders/[id]/billing-charges` — latest PO billing charges as .xlsx. */
import { fileResponse, underscoredFileName } from '@kitstak/auth/route-responses';
import { defineRoute } from '@/server/api/define-route';
import { idParamsSchema } from '@/server/repositories/platform-common';
import { billingChargesWorkbook } from '@/server/repositories/purchase-orders-print';

export const GET = defineRoute({
  permission: 'inventory.purchase_orders.download_billing_charges',
  params: idParamsSchema,
  handler: async ({ db, auth, params }) => {
    const { bytes, fileName } = await billingChargesWorkbook(db, auth.scope, params.id);
    return fileResponse(
      {
        fileName,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body: bytes,
      },
      { fileName: underscoredFileName },
    );
  },
});
