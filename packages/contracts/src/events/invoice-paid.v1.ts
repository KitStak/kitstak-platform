import { z } from 'zod';
import { envelope, id, currency, cents } from './workflow-fields';
export const invoicePaid = z
  .strictObject({
    ...envelope('invoice', 'paid', 'ledger'),
    payload: z.strictObject({
      invoiceId: z.uuid(),
      customerId: z.uuid(),
      amountPaidCents: cents,
      balanceCents: cents,
      currency,
      paidAt: z.iso.datetime(),
      sourceRefs: z.array(id),
    }),
  })
  .refine((v) => v.entityId === v.payload.invoiceId);
export type InvoicePaid = z.infer<typeof invoicePaid>;
