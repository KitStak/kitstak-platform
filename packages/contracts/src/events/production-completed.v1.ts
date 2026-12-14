import { z } from 'zod';
import { envelope, id } from './workflow-fields';
export const productionCompleted = z
  .strictObject({
    ...envelope('production', 'completed', 'projects'),
    payload: z.strictObject({
      programId: z.uuid(),
      buildId: z.uuid(),
      variantId: z.uuid(),
      unitsBuilt: z.int().positive(),
      workDate: z.iso.date(),
      workOrderId: id.nullable(),
    }),
  })
  .refine((v) => v.entityId === v.payload.buildId);
export type ProductionCompleted = z.infer<typeof productionCompleted>;
