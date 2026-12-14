import { z } from 'zod';
import { envelope } from './workflow-fields';
export const dealWon = z
  .strictObject({
    ...envelope('deal', 'won', 'crm'),
    payload: z.strictObject({ dealId: z.uuid(), boardId: z.uuid(), customerId: z.uuid().nullable() }),
  })
  .refine((v) => v.entityId === v.payload.dealId);
export type DealWon = z.infer<typeof dealWon>;
