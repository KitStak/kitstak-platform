/** The invoice input that the screens and the agent endpoint share, and the draft both can make (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { operation } from './_operation';

export const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));
export const optionalId = z
  .uuid()
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const decimal = z
  .string()
  .trim()
  .regex(/^[+-]?(\d+(\.\d*)?|\.\d+)$/, 'Type a number.');

export const lineSchema = z.object({
  itemId: optionalId,
  description: z.string().trim().max(1000),
  quantity: decimal,
  unitPrice: decimal,
  accountId: optionalId,
  taxRateId: optionalId,
  serviceDate: iso
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

export const invoiceSchema = z.object({
  customerId: z.uuid('Pick a customer.'),
  issueDate: iso,
  termsId: optionalId,
  dueDate: iso
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  poNumber: optionalText(100),
  memo: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z.array(lineSchema).max(500),
  discount: z
    .object({
      kind: z.enum(['percent', 'amount']),
      value: z.string().trim().min(1, 'Type the discount.').max(20),
    })
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

/** A draft: no number, posts nothing, counts for nothing until a person sends it. */
export const createInvoiceDraftOperation = operation(
  invoiceSchema.extend({ kind: z.enum(['invoice', 'credit_note']).default('invoice') }),
  async ({ kind, ...rest }, ctx) => ({
    id: await createInvoiceDraft(ctx, kind, rest),
  }),
);
