/** The labor operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createLaborClass,
  createLaborRate,
  previewLaborRate,
  updateLaborClass,
  updateLaborRate,
} from '@/server/domain';
import {
  code,
  color,
  isoDate,
  laborClassKind,
  multiplier,
  name,
  positiveBp,
  rateCents,
  text,
  uuid,
  version,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const classFields = {
  code: code.nullable().optional(),
  name: name(120),
  kind: laborClassKind.optional(),
  isDefault: z.boolean().optional(),
  color: color.optional(),
};
export const createClassSchema = z.object(classFields);
export const updateClassSchema = z.object({
  laborClassId: uuid,
  patch: z.object({ ...classFields, archived: z.boolean() }).partial(),
});
export const rateFields = {
  laborClassId: uuid,
  siteId: uuid.nullable().optional(),
  effectiveFrom: isoDate,
  wageCents: rateCents,
  payrollTaxBp: positiveBp.optional(),
  benefitsBp: positiveBp.optional(),
  otherBurdenBp: positiveBp.optional(),
  overheadPerHourCents: rateCents.optional(),
  overtimeMultiplier: multiplier.optional(),
  billRateCents: rateCents.nullable().optional(),
  note: text(500).nullable().optional(),
};
export const createRateSchema = z.object(rateFields);
export const ratePatch = z.object(rateFields).omit({ laborClassId: true }).partial();
export const updateRateSchema = z.object({ rateId: uuid, patch: ratePatch, version });
export const previewSchema = z.object({ ...rateFields, rateId: uuid.nullable().optional() });

export const createLaborClassOperation = operation(createClassSchema, (data, ctx) =>
  createLaborClass(ctx, data),
);

export const updateLaborClassOperation = operation(updateClassSchema, (data, ctx) =>
  updateLaborClass(ctx, data.laborClassId, data.patch),
);

export const createLaborRateOperation = operation(createRateSchema, (data, ctx) =>
  createLaborRate(ctx, data),
);

export const updateLaborRateOperation = operation(updateRateSchema, (data, ctx) =>
  updateLaborRate(ctx, data.rateId, data.patch, data.version),
);

export const previewLaborRateOperation = operation(previewSchema, (data, ctx) => previewLaborRate(ctx, data));
