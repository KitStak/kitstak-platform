import { z } from 'zod';
import { envelope, id, currency, cents } from './workflow-fields';
export const shipmentConfirmed = z
  .strictObject({
    ...envelope('shipment', 'confirmed', 'wms'),
    payload: z.strictObject({
      shipmentOrderId: id,
      customerId: z.uuid(),
      shippedAt: z.iso.datetime(),
      carrier: id.nullable(),
      tracking: id.nullable(),
      units: z.int().positive(),
      labelCostCents: cents.nullable(),
      currency,
    }),
  })
  .refine((v) => v.entityId === v.payload.shipmentOrderId);
export type ShipmentConfirmed = z.infer<typeof shipmentConfirmed>;
