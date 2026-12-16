/** The builds operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  cancelBuilds,
  createBuild,
  createBuilds,
  restoreBuilds,
  updateBuild,
} from '@/server/domain/programs';
import {
  containerKey,
  isoDate,
  price,
  programKey,
  qty,
  uuid,
  version,
} from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const createSchema = z.object({
  containerKey,
  variantId: uuid.nullable().optional(),
  buildDate: isoDate,
  plannedQty: qty,
  title: z.string().trim().max(500).nullable().optional(),
  titleNote: z.string().trim().max(60).nullable().optional(),
  assigneeId: uuid.nullable().optional(),
  statusId: uuid.nullable().optional(),
  rateOverride: price.nullable().optional(),
  reason: z.string().max(500).nullable().optional(),
});
export const createManySchema = z.object({
  key: programKey,
  rows: z
    .array(
      z.object({
        variantId: uuid.nullable(),
        buildDate: isoDate,
        plannedQty: qty,
        assigneeId: uuid.nullable().optional(),
        title: z.string().max(500).nullable().optional(),
        titleNote: z.string().max(100).nullable().optional(),
      }),
    )
    .max(500),
});
export const idsSchema = z.object({ ids: z.array(uuid).min(1).max(500) });
export const updateSchema = z.object({
  taskId: uuid,
  expectedVersion: version.nullable().optional(),
  patch: z.object({
    variantId: uuid.nullable().optional(),
    buildDate: isoDate.optional(),
    plannedQty: qty.optional(),
    priorQty: qty.optional(),
    rateOverride: price.nullable().optional(),
    rateOverrideReason: z.string().max(500).nullable().optional(),
    title: z.string().trim().min(1).max(500).optional(),
    assigneeId: uuid.nullable().optional(),
  }),
});

export const createBuildOperation = operation(createSchema, (data, ctx) =>
  createBuild(ctx, data.containerKey, data),
);

export const createBuildsOperation = operation(createManySchema, (data, ctx) =>
  createBuilds(ctx, data.key, data.rows),
);

export const updateBuildOperation = operation(updateSchema, (data, ctx) =>
  updateBuild(
    ctx,
    data.taskId,
    {
      ...data.patch,
      rateOverride:
        data.patch.rateOverride === undefined
          ? undefined
          : data.patch.rateOverride
            ? data.patch.rateOverride.replace('$', '')
            : null,
    },
    data.expectedVersion ?? null,
  ),
);

export const cancelBuildsOperation = operation(idsSchema, (data, ctx) => cancelBuilds(ctx, data.ids));

export const restoreBuildsOperation = operation(idsSchema, (data, ctx) => restoreBuilds(ctx, data.ids));
