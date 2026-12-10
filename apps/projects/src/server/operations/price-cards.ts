/** The price cards operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  addOneTimeCharge,
  createDraftVersion,
  publishVersion,
  updateDraftVersion,
  updateOneTimeCharge,
} from '@/server/domain/programs';
import { cents, isoDate, lines, programKey, rules, uuid, version } from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const createSchema = z.object({
  key: programKey,
  from: z.union([z.literal('current'), z.literal('empty'), uuid]),
  effectiveFrom: isoDate,
});
export const updateSchema = z.object({
  versionId: uuid,
  expectedVersion: version,
  effectiveFrom: isoDate.optional(),
  label: z.string().max(80).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  lines: lines.optional(),
  rules: rules.optional(),
});
export const publishSchema = z.object({ versionId: uuid, expectedVersion: version });
export const chargeSchema = z.object({
  key: programKey,
  kind: z.enum(['setup', 'adjustment']),
  chargeOn: isoDate,
  amountCents: cents,
  label: z.string().trim().min(1).max(120),
  reason: z.string().max(2000).nullable().optional(),
  variantId: uuid.nullable().optional(),
  countsTowardMinimum: z.boolean().optional(),
});
export const chargeUpdateSchema = z.object({
  id: uuid,
  expectedVersion: version,
  patch: chargeSchema.omit({ key: true, kind: true }).partial(),
});

export const createDraftVersionOperation = operation(createSchema, (data, ctx) =>
  createDraftVersion(ctx, data.key, { from: data.from, effectiveFrom: data.effectiveFrom }),
);

export const updateDraftVersionOperation = operation(updateSchema, (data, ctx) =>
  updateDraftVersion(ctx, data.versionId, data, data.expectedVersion),
);

export const publishVersionOperation = operation(publishSchema, (data, ctx) =>
  publishVersion(ctx, data.versionId, data.expectedVersion),
);

export const addOneTimeChargeOperation = operation(chargeSchema, (data, ctx) =>
  addOneTimeCharge(ctx, data.key, data),
);

export const updateOneTimeChargeOperation = operation(chargeUpdateSchema, (data, ctx) =>
  updateOneTimeCharge(ctx, data.id, data.patch, data.expectedVersion),
);
