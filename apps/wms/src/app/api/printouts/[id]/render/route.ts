/**
 * `POST /api/printouts/[id]/render` `{ orderIds }` — prints real records with this template's
 * saved layout (PDF, inline). Used by template-aware printing (REQ-1) and the list "Preview".
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { idParamsSchema, idSchema } from '@/server/repositories/platform-common';
import { assertTemplateInScope, getPrintout, previewPdf } from '@/server/repositories/printouts';

/** A person who holds one of these works on every template, whatever customers it is limited to. */
const DESIGNER = [
  'settings.printouts_labels.view',
  'settings.printouts_labels.create',
  'settings.printouts_labels.edit',
] as const;

export const POST = defineRoute({
  // Template designers, or anyone allowed to print the source documents. Records are further
  // scoped to the caller's warehouses and clients in `orderRecord` (out-of-scope ids are dropped).
  // Anyone but a designer may use only a template open to one of their customers (F-162).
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
    if (!DESIGNER.some((key) => auth.permissions.has(key)))
      await assertTemplateInScope(db, auth.scope, params.id);
    const t = await getPrintout(db, params.id);
    const bytes = await previewPdf(db, auth, t.typeKey, t.layout, body.orderIds);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `inline; filename="${t.name.replace(/[^A-Za-z0-9 _-]/g, '')}.pdf"`,
      },
    });
  },
});
