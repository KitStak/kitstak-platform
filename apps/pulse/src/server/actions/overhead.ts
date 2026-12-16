'use server';
import type { z } from 'zod';
import {
  recurringCostActiveSchema,
  recurringCostSchema,
  saveRecurringCostOperation,
  setRecurringCostActiveOperation,
} from '@/server/operations/overhead';
import { runAction } from './_action';

export type SaveRecurringCostActionInput = z.input<typeof recurringCostSchema>;
/** Adds or changes a repeating company cost (rent, insurance, a salaried person's pay). */
export async function saveRecurringCostAction(input: SaveRecurringCostActionInput) {
  return runAction(saveRecurringCostOperation.schema, input, saveRecurringCostOperation.run, {
    permission: 'cost:manage',
  });
}

export type SetRecurringCostActiveActionInput = z.input<typeof recurringCostActiveSchema>;
/** Pauses or resumes a repeating company cost. */
export async function setRecurringCostActiveAction(input: SetRecurringCostActiveActionInput) {
  return runAction(setRecurringCostActiveOperation.schema, input, setRecurringCostActiveOperation.run, {
    permission: 'cost:manage',
  });
}
