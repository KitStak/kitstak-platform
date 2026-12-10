/** The variants operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createVariants,
  restoreVariant,
  retireVariant,
  saveAttributes,
  setVariantRate,
  updateVariant,
} from '@/server/domain/programs';
import { axes, isoDate, price, programKey, qty, uuid, version } from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const row = z.object({
  name: z.string().trim().min(1).max(80),
  key: z.string().trim().min(1).max(16),
  sku: z.string().trim().max(64).nullable().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  defaultQty: qty.nullable().optional(),
  packQty: qty.nullable().optional(),
  stdMinutesPerUnit: z
    .string()
    .regex(/^\d{1,6}(\.\d{1,3})?$/)
    .nullable()
    .optional(),
  materialCostPerUnit: price.nullable().optional(),
  color: z.string().max(24).nullable().optional(),
  coreItemId: uuid.nullable().optional(),
  unitPrice: price.nullable().optional(),
});
export const createSchema = z.object({ key: programKey, rows: z.array(row).min(1).max(200) });
export const updateSchema = z.object({
  id: uuid,
  expectedVersion: version,
  patch: row.omit({ coreItemId: true, unitPrice: true }).partial(),
});
export const idOnly = z.object({ id: uuid });
export const attributesSchema = z.object({
  key: programKey,
  axes,
  valuesForExisting: z.record(z.string(), z.string()).optional(),
});
export const rateSchema = z.object({
  variantId: uuid,
  unitPrice: price.nullable(),
  startsOn: isoDate.nullable().optional(),
});

export const createVariantsOperation = operation(createSchema, (data, ctx) =>
  createVariants(
    ctx,
    data.key,
    data.rows.map((r) => ({ ...r, unitPrice: r.unitPrice ? r.unitPrice.replace('$', '') : null })),
  ),
);

export const updateVariantOperation = operation(updateSchema, (data, ctx) =>
  updateVariant(ctx, data.id, data.patch, data.expectedVersion),
);

export const retireVariantOperation = operation(idOnly, async (data, ctx) => {
  await retireVariant(ctx, data.id);
  return {};
});

export const restoreVariantOperation = operation(idOnly, async (data, ctx) => {
  await restoreVariant(ctx, data.id);
  return {};
});

export const saveAttributesOperation = operation(attributesSchema, (data, ctx) =>
  saveAttributes(ctx, data.key, data.axes, { valuesForExisting: data.valuesForExisting }),
);

export const setVariantRateOperation = operation(rateSchema, (data, ctx) =>
  setVariantRate(ctx, data.variantId, {
    unitPrice: data.unitPrice ? data.unitPrice.replace('$', '') : null,
    startsOn: data.startsOn,
  }),
);
