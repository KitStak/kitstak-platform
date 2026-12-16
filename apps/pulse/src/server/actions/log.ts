'use server';
import { z } from 'zod';
import {
  deleteIndirectEntry,
  deletePaidHours,
  deleteProductionEntries,
  markDayComplete,
  restoreIndirectEntry,
  restorePaidHours,
  restoreProductionEntries,
  reviewDay,
  startJobForDay,
} from '@/server/domain';
import {
  bulkSchema,
  indirectSchema,
  paidSchema,
  saveProductionEntryOperation,
  saveProductionBulkOperation,
  saveIndirectEntryOperation,
  savePaidHoursOperation,
} from '@/server/operations/log';
import { runAction } from './_action';
import { isoDate, productionInput, text, uuid } from './schemas';

export type SaveProductionActionInput = z.input<typeof productionInput>;
/**
 * Saves one production row. A row that already exists needs the version the editor read, or the answer
 * is CONFLICT. Does not revalidate the page: the caller keeps its own state.
 */
export async function saveProductionEntryAction(input: SaveProductionActionInput) {
  return runAction(saveProductionEntryOperation.schema, input, saveProductionEntryOperation.run, {
    permission: 'production:log',
    revalidate: false,
  });
}

/**
 * Saves many rows at once, all or nothing (paste, "Copy yesterday's crew"). A row that already exists needs
 * the version the editor read, and two lines for one job, day, shift and labor type are refused.
 */
export async function saveProductionBulkAction(input: z.input<typeof bulkSchema>) {
  return runAction(saveProductionBulkOperation.schema, input, saveProductionBulkOperation.run, {
    permission: 'production:log',
  });
}

const idsSchema = z.object({ ids: z.array(uuid).min(1).max(2000) });
/** Soft deletes entries. Pair with `restoreProductionEntriesAction` for the undo toast. */
export async function deleteProductionEntriesAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => deleteProductionEntries(ctx, data.ids), {
    permission: 'production:log',
  });
}
export async function restoreProductionEntriesAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => restoreProductionEntries(ctx, data.ids), {
    permission: 'production:log',
  });
}

export type SaveIndirectActionInput = z.input<typeof indirectSchema>;
/** Time not on a job: meetings, cleanup, waiting and so on. */
export async function saveIndirectEntryAction(input: SaveIndirectActionInput) {
  return runAction(saveIndirectEntryOperation.schema, input, saveIndirectEntryOperation.run, {
    permission: 'production:log',
  });
}

const idSchema = z.object({ id: uuid });
export async function deleteIndirectEntryAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteIndirectEntry(ctx, data.id), {
    permission: 'production:log',
  });
}
export async function restoreIndirectEntryAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => restoreIndirectEntry(ctx, data.id), {
    permission: 'production:log',
  });
}

/** Paid hours for a site, day and labor class (one row per key). */
export async function savePaidHoursAction(input: z.input<typeof paidSchema>) {
  return runAction(savePaidHoursOperation.schema, input, savePaidHoursOperation.run, {
    permission: 'production:log',
  });
}
export async function deletePaidHoursAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deletePaidHours(ctx, data.id), {
    permission: 'production:log',
  });
}
export async function restorePaidHoursAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => restorePaidHours(ctx, data.id), {
    permission: 'production:log',
  });
}

const completeSchema = z.object({ siteId: uuid.nullable().optional(), date: isoDate });
/** "Mark day complete". */
export async function markDayCompleteAction(input: z.input<typeof completeSchema>) {
  return runAction(completeSchema, input, (data, ctx) => markDayComplete(ctx, data), {
    permission: 'production:log',
  });
}

const reviewSchema = z.object({
  siteId: uuid,
  date: isoDate,
  decision: z.enum(['approve', 'send_back', 'reopen']),
  note: text(1000).nullable().optional(),
});
/** Approve a completed day, send it back with a note, or reopen it. */
export async function reviewDayAction(input: z.input<typeof reviewSchema>) {
  return runAction(reviewSchema, input, (data, ctx) => reviewDay(ctx, data), { permission: 'day:review' });
}

const startSchema = z.object({ jobId: uuid, date: isoDate });
/** Puts a planned or on hold job on the day so work can be logged on it (the "Log work" links from CRM and WMS). */
export async function startJobForDayAction(input: z.input<typeof startSchema>) {
  return runAction(startSchema, input, (data, ctx) => startJobForDay(ctx, data.jobId, data.date), {
    permission: 'job:manage',
  });
}
