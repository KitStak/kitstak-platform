/** The customer and vendor operations that both the screens and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createCustomer, updateCustomer } from '@/server/domain/customers';
import { createVendor, updateVendor } from '@/server/domain/vendors';
import { VENDOR_KINDS } from '@/lib/vendor-kinds';
import { operation } from './_operation';

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  text(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));
const optionalId = z
  .uuid()
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const address = z
  .object({
    line1: text(200).optional(),
    city: text(120).optional(),
    region: text(120).optional(),
    postalCode: text(40).optional(),
    country: text(80).optional(),
  })
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const customerSchema = z.object({
  code: text(40).min(1, 'Give the customer a code.'),
  name: text(200).min(1, 'Give the customer a name.'),
  phone: optionalText(60),
  billingContactName: optionalText(200),
  billingEmails: z
    .array(z.email('That is not an email address.').max(200))
    .max(10, 'Give 10 email addresses at most.'),
  billingAddress: address,
  termsId: optionalId,
  defaultTaxRateId: optionalId,
  taxExempt: z.boolean(),
  exemptionNote: optionalText(500),
  remindersEnabled: z.boolean(),
  notes: optionalText(2000),
});

export const createCustomerOperation = operation(customerSchema, async (data, ctx) => ({
  id: await createCustomer(ctx, data),
}));
export const updateCustomerOperation = operation(
  customerSchema.extend({ id: z.uuid(), version: z.number().int().min(0) }),
  ({ id, version, ...rest }, ctx) => updateCustomer(ctx, id, rest, version),
);

const vendorSchema = z.object({
  name: text(200).min(1, 'Give the vendor a name.'),
  kinds: z.array(z.enum(VENDOR_KINDS)).max(VENDOR_KINDS.length),
  email: z
    .union([z.email('That is not an email address.'), z.literal('')])
    .nullable()
    .optional()
    .transform((value) => value || null),
  phone: optionalText(60),
  address,
  notes: optionalText(2000),
  termsId: optionalId,
  defaultAccountId: optionalId,
  tracks1099: z.boolean(),
  w9OnFile: z.boolean(),
});

export const createVendorOperation = operation(vendorSchema, async (data, ctx) => ({
  id: await createVendor(ctx, data),
}));
export const updateVendorOperation = operation(
  vendorSchema.extend({
    id: z.uuid(),
    version: z.number().int().min(0),
    confirmRemoveKinds: z.array(z.enum(VENDOR_KINDS)).optional(),
  }),
  ({ id, version, confirmRemoveKinds, ...rest }, ctx) =>
    updateVendor(ctx, id, rest, { version, confirmRemoveKinds }),
);
