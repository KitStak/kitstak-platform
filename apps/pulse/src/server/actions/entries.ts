'use server';
import { z } from 'zod';
import {
  deleteCost,
  deleteMaterialUsage,
  deleteRevenue,
  deleteVasEntry,
  restoreCost,
  restoreMaterialUsage,
  restoreRevenue,
  restoreVasEntry,
} from '@/server/domain';
import {
  usageSchema,
  costSchema,
  revenueSchema,
  vasSchema,
  saveMaterialUsageOperation,
  saveCostOperation,
  saveRevenueOperation,
  saveVasEntryOperation,
} from '@/server/operations/entries';
import { runAction } from './_action';
import { uuid } from './schemas';

const idSchema = z.object({ id: uuid });
type IdInput = z.input<typeof idSchema>;

export type SaveMaterialUsageActionInput = z.input<typeof usageSchema>;
export async function saveMaterialUsageAction(input: SaveMaterialUsageActionInput) {
  return runAction(saveMaterialUsageOperation.schema, input, saveMaterialUsageOperation.run, {
    permission: 'material:log',
  });
}
export async function deleteMaterialUsageAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => deleteMaterialUsage(ctx, data.id), {
    permission: 'material:log',
  });
}
export async function restoreMaterialUsageAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => restoreMaterialUsage(ctx, data.id), {
    permission: 'material:log',
  });
}

export type SaveCostActionInput = z.input<typeof costSchema>;
/** A job cost, a client cost (no job) or a company cost (neither). */
export async function saveCostAction(input: SaveCostActionInput) {
  return runAction(saveCostOperation.schema, input, saveCostOperation.run, { permission: 'cost:manage' });
}
export async function deleteCostAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => deleteCost(ctx, data.id), { permission: 'cost:manage' });
}
export async function restoreCostAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => restoreCost(ctx, data.id), { permission: 'cost:manage' });
}

export type SaveRevenueActionInput = z.input<typeof revenueSchema>;
/** An invoice (billed memo), a fee, an adjustment or a credit. */
export async function saveRevenueAction(input: SaveRevenueActionInput) {
  return runAction(saveRevenueOperation.schema, input, saveRevenueOperation.run, {
    permission: 'revenue:manage',
  });
}
export async function deleteRevenueAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => deleteRevenue(ctx, data.id), {
    permission: 'revenue:manage',
  });
}
export async function restoreRevenueAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => restoreRevenue(ctx, data.id), {
    permission: 'revenue:manage',
  });
}

export type SaveVasEntryActionInput = z.input<typeof vasSchema>;
/** One extra service entry: quantity, price, and the labor it took. */
export async function saveVasEntryAction(input: SaveVasEntryActionInput) {
  return runAction(saveVasEntryOperation.schema, input, saveVasEntryOperation.run, {
    permission: 'vas:manage',
  });
}
export async function deleteVasEntryAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => deleteVasEntry(ctx, data.id), {
    permission: 'vas:manage',
  });
}
export async function restoreVasEntryAction(input: IdInput) {
  return runAction(idSchema, input, (data, ctx) => restoreVasEntry(ctx, data.id), {
    permission: 'vas:manage',
  });
}
