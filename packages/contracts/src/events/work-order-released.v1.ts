import { z } from 'zod';
import { envelope, id } from './workflow-fields';
export const workOrderReleased = z
  .strictObject({
    ...envelope('work_order', 'released', 'wms'),
    payload: z.strictObject({
      workOrderId: id,
      code: id,
      buildId: z.uuid().nullable(),
      customerId: z.uuid(),
      kitItemId: id,
      quantity: z.int().positive(),
      warehouseId: id,
      dueOn: z.iso.date().nullable(),
    }),
  })
  .refine((v) => v.entityId === v.payload.workOrderId);
export type WorkOrderReleased = z.infer<typeof workOrderReleased>;
