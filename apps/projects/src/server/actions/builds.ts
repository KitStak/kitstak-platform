'use server';
import { requestWork } from '@/server/domain/programs/request-work';
import { z } from 'zod';
import {
  closeShort,
  copyDay,
  duplicateBuild,
  finishBuild,
  moveBuild,
  splitBuild,
  splitBuilds,
  undoCreateBuilds,
  undoSplitBuilds,
} from '@/server/domain/programs';
import {
  createSchema,
  createManySchema,
  idsSchema,
  updateSchema,
  createBuildOperation,
  createBuildsOperation,
  updateBuildOperation,
  cancelBuildsOperation,
  restoreBuildsOperation,
} from '@/server/operations/builds';
import { runAction } from './_action';
import { containerKey, isoDate, programKey, qty, uuid } from './program-schemas';

export async function createBuildAction(input: z.input<typeof createSchema>) {
  return runAction(createBuildOperation.schema, input, createBuildOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function createBuildsAction(input: z.input<typeof createManySchema>) {
  return runAction(createBuildsOperation.schema, input, createBuildsOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function undoCreateBuildsAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => undoCreateBuilds(ctx, data.ids), {
    permission: 'core.org.read',
    revalidate: false,
  });
}
export async function cancelBuildsAction(input: z.input<typeof idsSchema>) {
  return runAction(cancelBuildsOperation.schema, input, cancelBuildsOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}
export async function restoreBuildsAction(input: z.input<typeof idsSchema>) {
  return runAction(restoreBuildsOperation.schema, input, restoreBuildsOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function updateBuildAction(input: z.input<typeof updateSchema>) {
  return runAction(updateBuildOperation.schema, input, updateBuildOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const moveSchema = z.object({
  taskId: uuid,
  toContainerKey: containerKey,
  variantId: uuid.nullable().optional(),
});
export async function moveBuildAction(input: z.input<typeof moveSchema>) {
  return runAction(
    moveSchema,
    input,
    (data, ctx) =>
      moveBuild(ctx, data.taskId, { toContainerKey: data.toContainerKey, variantId: data.variantId }),
    { permission: 'core.org.read', revalidate: false },
  );
}

const splitSchema = z.object({ taskId: uuid, qty: qty.nullable().optional(), toDate: isoDate });
export async function splitBuildAction(input: z.input<typeof splitSchema>) {
  return runAction(
    splitSchema,
    input,
    (data, ctx) => splitBuild(ctx, data.taskId, { qty: data.qty, toDate: data.toDate }),
    { permission: 'core.org.read', revalidate: false },
  );
}

const splitManySchema = z.object({ ids: z.array(uuid).min(1).max(500), toDate: isoDate });
/** Close sheet "Move the rest" for many builds in one transaction; returns the new build ids. */
export async function splitBuildsAction(input: z.input<typeof splitManySchema>) {
  return runAction(
    splitManySchema,
    input,
    (data, ctx) => splitBuilds(ctx, data.ids, { toDate: data.toDate }),
    { permission: 'core.org.read', revalidate: false },
  );
}

const undoSplitSchema = z.object({ newBuildIds: z.array(uuid).min(1).max(500) });
/** Undo for Move the rest: removes the new builds and reopens the originals at their planned qty. */
export async function undoSplitBuildsAction(input: z.input<typeof undoSplitSchema>) {
  return runAction(undoSplitSchema, input, (data, ctx) => undoSplitBuilds(ctx, data.newBuildIds), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const finishSchema = z.object({
  taskId: uuid,
  chargeOn: z.enum(['first_finished', 'new_date']).default('first_finished'),
  statusId: uuid.nullable().optional(),
});
/** Done with the 5.8 charge choice ("Charge the batch fee on Nov 20 (first finished)" or "Charge on the new date"). */
export async function finishBuildAction(input: z.input<typeof finishSchema>) {
  return runAction(
    finishSchema,
    input,
    (data, ctx) =>
      finishBuild(ctx, data.taskId, { chargeOn: data.chargeOn, statusId: data.statusId ?? null }),
    { permission: 'core.org.read', revalidate: false },
  );
}

const shortSchema = z.object({
  taskId: uuid,
  reason: z.string().trim().min(1, 'Say why the build closed short.').max(500),
});
export async function closeShortAction(input: z.input<typeof shortSchema>) {
  return runAction(shortSchema, input, (data, ctx) => closeShort(ctx, data.taskId, { reason: data.reason }), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const duplicateSchema = z.object({
  taskId: uuid,
  to: z.union([z.enum(['here', 'tomorrow', 'next_scheduled']), isoDate]),
});
export async function duplicateBuildAction(input: z.input<typeof duplicateSchema>) {
  return runAction(duplicateSchema, input, (data, ctx) => duplicateBuild(ctx, data.taskId, { to: data.to }), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const copyDaySchema = z.object({
  key: programKey,
  fromDate: isoDate,
  toDates: z.array(isoDate).min(1).max(31),
  mode: z.enum(['planned', 'built']),
});
export async function copyDayAction(input: z.input<typeof copyDaySchema>) {
  return runAction(copyDaySchema, input, (data, ctx) => copyDay(ctx, data.key, data), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function requestWorkAction(input: { key: string; taskId: string }) {
  return runAction(
    z.object({ key: containerKey, taskId: uuid }),
    input,
    (data, ctx) => requestWork(ctx, data.key, data.taskId),
    { permission: 'core.org.read' },
  );
}
