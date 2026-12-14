import { z } from 'zod';
export const approvedQuote = z
  .strictObject({
    type: z.literal('quote.approved.v1'),
    source: z.literal('crm'),
    tenantId: z.uuid(),
    actorId: z.uuid(),
    eventId: z.uuid(),
    entityType: z.literal('quote'),
    entityId: z.uuid(),
    entityVersion: z.literal(1),
    occurredAt: z.iso.datetime(),
    payload: z.strictObject({
      quoteId: z.uuid(),
      dealId: z.uuid(),
      customerId: z.uuid(),
      approvedAmountCents: z.string().regex(/^[1-9][0-9]{0,18}$/),
      currency: z.string().regex(/^[A-Z]{3}$/),
      ledgerEstimateId: z.uuid(),
    }),
  })
  .refine(
    (v) =>
      v.entityId === v.payload.quoteId &&
      v.payload.approvedAmountCents.padStart(19, '0') <= '9223372036854775807',
  );
export type ApprovedQuote = z.infer<typeof approvedQuote>;
