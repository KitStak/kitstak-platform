/**
 * `POST /api/printouts/[id]/render` `{ orderIds }` — prints real records with this template's
 * saved layout (PDF, inline). Used by template-aware printing (REQ-1) and the list "Preview".
 */
import { fileResponse, underscoredFileNameWithSpaces } from '@kitstak/auth/route-responses';
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { idParamsSchema, idSchema } from '@/server/repositories/platform-common';
import { getPrintout, previewPdf } from '@/server/repositories/printouts';

export const POST = defineRoute({
  // Template designers, or anyone allowed to print the source documents. Records are further
  // scoped to the caller's warehouses and clients in `orderRecord` (out-of-scope ids are dropped).
  // The template must be open to one of the caller's customers (F-162, F-172).
  permission: [
    'settings.printouts_labels.view',
    'settings.printouts_labels.create',
    'settings.printouts_labels.edit',
    'fulfillment.shipment_orders.print_packing_slip',
    'fulfillment.shipment_orders.print_picking_list',
    'fulfillment.shipment_orders.batch_picking_list',
    'fulfillment.packing_station.print_packing_slip',
  ],
  params: idParamsSchema,
  body: z.object({ orderIds: z.array(idSchema).max(200).default([]) }),
  transaction: false,
  handler: async ({ db, auth, params, body }) => {
    const t = await getPrintout(db, auth.scope, params.id);
    const bytes = await previewPdf(db, auth, t.typeKey, t.layout, body.orderIds);
    return fileResponse(
      {
        fileName: `${t.name.replace(/[^A-Za-z0-9 _-]/g, '')}.pdf`,
        contentType: 'application/pdf',
        body: bytes,
        inline: true,
      },
      { fileName: underscoredFileNameWithSpaces },
    );
  },
});
