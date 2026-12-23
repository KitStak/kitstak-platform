import { z } from 'zod';
import { envelope, id, currency, cents } from './workflow-fields';
/** The invoice as it stands after a payment was applied. `amountPaidCents` is everything collected on
 * it so far (no credits, no write offs), `balanceCents` what is still open, `paidAt` the day the money
 * counts from and `sourceRefs` the Ledger payment behind this event. */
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
