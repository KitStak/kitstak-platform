/** The catalog operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createClient,
  createItem,
  createJobType,
  createVasService,
  updateClient,
  updateItem,
  updateJobType,
  updateVasService,
} from '@/server/domain';
import {
  bp,
  code,
  color,
  name,
  pace,
  partsOwner,
  pricingModel,
  text,
  unitPrice,
  uuid,
  vasBilling,
  version,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const clientFields = {
  code: code.nullable().optional(),
  name: name(200),
  status: z.enum(['active', 'inactive']).optional(),
  contactName: text(200).nullable().optional(),
  contactEmail: z
    .union([z.email('That email does not look right.'), z.literal('')])
    .nullable()
    .optional(),
  phone: text(60).nullable().optional(),
  targetMarginBp: bp.nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(3650).nullable().optional(),
  partsOwner: partsOwner.nullable().optional(),
  notes: text(5000).nullable().optional(),
  color: color.optional(),
  coreCustomerId: uuid.nullable().optional(),
  crmAccountItemId: uuid.nullable().optional(),
};
export const createClientSchema = z.object({ ...clientFields, confirmNew: z.boolean().optional() });
export const updateClientSchema = z.object({
  clientId: uuid,
  patch: z.object(clientFields).partial(),
  version,
  confirmNew: z.boolean().optional(),
});
export const jobTypeFields = {
  code: code.nullable().optional(),
  name: name(120),
  unitLabel: z.string().trim().min(1).max(30).optional(),
  defaultPricingModel: pricingModel.optional(),
  defaultLaborClassId: uuid.nullable().optional(),
  defaultStandardUph: pace.nullable().optional(),
  targetMarginBp: bp.nullable().optional(),
  color: color.optional(),
  icon: z.string().max(40).nullable().optional(),
  position: z.number().int().min(0).max(10_000).optional(),
};
export const createJobTypeSchema = z.object(jobTypeFields);
export const updateJobTypeSchema = z.object({
  jobTypeId: uuid,
  patch: z.object({ ...jobTypeFields, archived: z.boolean() }).partial(),
});
export const itemFields = {
  sku: code,
  name: name(200),
  uom: z.string().trim().min(1).max(20).optional(),
  unitCost: unitPrice.optional(),
  suppliedBy: partsOwner.nullable().optional(),
  clientId: uuid.nullable().optional(),
};
export const createItemSchema = z.object(itemFields);
export const updateItemSchema = z.object({ itemId: uuid, patch: z.object(itemFields).partial(), version });
export const serviceFields = {
  sharedCode: z.string().trim().max(64).nullable().optional(),
  previousSharedCode: z.string().trim().max(64).nullable().optional(),
  code: code.nullable().optional(),
  name: name(200),
  unitLabel: z.string().trim().min(1).max(30).optional(),
  billing: vasBilling.optional(),
  defaultPrice: unitPrice.nullable().optional(),
  defaultCostPerUnit: unitPrice.nullable().optional(),
  standardUph: pace.nullable().optional(),
  defaultLaborClassId: uuid.nullable().optional(),
  color: color.optional(),
  active: z.boolean().optional(),
};
export const createServiceSchema = z.object(serviceFields);
export const updateServiceSchema = z.object({
  serviceId: uuid,
  patch: z.object(serviceFields).partial(),
  version,
});

export const createClientOperation = operation(createClientSchema, (data, ctx) =>
  createClient(ctx, data, { guardLookAlike: true }),
);

export const updateClientOperation = operation(updateClientSchema, (data, ctx) =>
  updateClient(ctx, data.clientId, { ...data.patch, confirmNew: data.confirmNew }, data.version, {
    guardLookAlike: true,
  }),
);

export const createJobTypeOperation = operation(createJobTypeSchema, (data, ctx) => createJobType(ctx, data));

export const updateJobTypeOperation = operation(updateJobTypeSchema, (data, ctx) =>
  updateJobType(ctx, data.jobTypeId, data.patch),
);

export const createItemOperation = operation(createItemSchema, (data, ctx) => createItem(ctx, data));

export const updateItemOperation = operation(updateItemSchema, (data, ctx) =>
  updateItem(ctx, data.itemId, data.patch, data.version),
);

export const createVasServiceOperation = operation(createServiceSchema, (data, ctx) =>
  createVasService(ctx, data),
);

export const updateVasServiceOperation = operation(updateServiceSchema, (data, ctx) =>
  updateVasService(ctx, data.serviceId, data.patch, data.version),
);
