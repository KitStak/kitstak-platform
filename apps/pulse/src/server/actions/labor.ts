'use server';
import { z } from 'zod';
import { deleteLaborClass, deleteLaborRate } from '@/server/domain';
import {
  createClassSchema,
  updateClassSchema,
  createRateSchema,
  updateRateSchema,
  previewSchema,
  createLaborClassOperation,
  updateLaborClassOperation,
  createLaborRateOperation,
  updateLaborRateOperation,
  previewLaborRateOperation,
} from '@/server/operations/labor';
import { runAction } from './_action';
import { uuid } from './schemas';

export async function createLaborClassAction(input: z.input<typeof createClassSchema>) {
  return runAction(createLaborClassOperation.schema, input, createLaborClassOperation.run);
}

export async function updateLaborClassAction(input: z.input<typeof updateClassSchema>) {
  return runAction(updateLaborClassOperation.schema, input, updateLaborClassOperation.run);
}

const classIdSchema = z.object({ laborClassId: uuid });
export async function deleteLaborClassAction(input: z.input<typeof classIdSchema>) {
  return runAction(classIdSchema, input, (data, ctx) => deleteLaborClass(ctx, data.laborClassId));
}

export type CreateLaborRateActionInput = z.input<typeof createRateSchema>;
/** Adds a dated rate row and restamps the entries it now applies to (open months only). */
export async function createLaborRateAction(input: CreateLaborRateActionInput) {
  return runAction(createLaborRateOperation.schema, input, createLaborRateOperation.run);
}

export async function updateLaborRateAction(input: z.input<typeof updateRateSchema>) {
  return runAction(updateLaborRateOperation.schema, input, updateLaborRateOperation.run);
}

const rateIdSchema = z.object({ rateId: uuid });
export async function deleteLaborRateAction(input: z.input<typeof rateIdSchema>) {
  return runAction(rateIdSchema, input, (data, ctx) => deleteLaborRate(ctx, data.rateId));
}

/** "This changes 212 entries and lowers profit by $1,430 across 9 jobs." Saves nothing. */
export async function previewLaborRateAction(input: z.input<typeof previewSchema>) {
  return runAction(previewLaborRateOperation.schema, input, previewLaborRateOperation.run, {
    revalidate: false,
    read: true,
  });
}
