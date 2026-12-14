import { z } from 'zod';
import { envelope, id, units } from './workflow-fields';
export const inventoryReceived = z
  .strictObject({
    ...envelope('inventory', 'received', 'wms'),
    payload: z.strictObject({
      receiptId: id,
      purchaseOrderId: id,
      customerId: z.uuid(),
      lines: z.array(z.strictObject({ itemId: id, expected: units, received: units, damaged: units })).min(1),
      receivedAt: z.iso.datetime(),
    }),
  })
  .refine((v) => v.entityId === v.payload.receiptId);
export type InventoryReceived = z.infer<typeof inventoryReceived>;
