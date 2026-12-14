import { z } from 'zod';
const id = z.string().trim().min(1).max(200);
export const billSent = z
  .object({
    type: z.literal('warehouse_bill.sent.v1'),
    eventId: z.uuid(),
    tenantId: z.uuid(),
    source: z.literal('wms'),
    actorId: z.uuid().nullable(),
    entityId: id,
    entityType: z.literal('warehouse_bill'),
    entityVersion: z.number().int().nonnegative().nullable(),
    occurredAt: z.iso.datetime(),
    payload: z.object({
      billId: id,
      billNumber: id,
      customerId: id,
      periodStart: z.string(),
      periodEnd: z.string().min(1),
      totalCents: z.number().int(),
    }),
  })
  .refine((e) => e.entityId === e.payload.billId);
export type BillSent = z.infer<typeof billSent>;
