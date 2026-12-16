'use server';
import { z } from 'zod';
import {
  addJobLink,
  bulkUpdateJobs,
  deleteJob,
  deleteJobPrice,
  deletePlan,
  duplicateJob,
  makeBudgetFromQuote,
  quickAddJob,
  removeJobLink,
  restoreJob,
  linkProgramToJob,
} from '@/server/domain';
import {
  createJobSchema,
  updateJobSchema,
  statusSchema,
  archiveSchema,
  priceSchema,
  savePlanSchema,
  noteSchema,
  createJobOperation,
  updateJobOperation,
  setJobStatusOperation,
  archiveJobOperation,
  setJobPriceOperation,
  savePlanOperation,
  addNoteOperation,
} from '@/server/operations/jobs';
import { runAction } from './_action';
import { jobLink, jobStatus, name, nullableDate, planKind, quantity, unitPrice, uuid } from './schemas';

export type CreateJobActionInput = z.input<typeof createJobSchema>;
/** The "More options" new job form: basics, price and plan, links. */
export async function createJobAction(input: CreateJobActionInput) {
  return runAction(createJobOperation.schema, input, createJobOperation.run, { permission: 'job:manage' });
}

const quickAddSchema = z
  .object({
    clientId: uuid.nullable().optional(),
    clientName: z.string().trim().max(200).nullable().optional(),
    createClient: z.boolean().optional(),
    name: name(200),
    plannedUnits: quantity.nullable().optional(),
    unitPrice: unitPrice.nullable().optional(),
    siteId: uuid.nullable().optional(),
  })
  .refine((data) => Boolean(data.clientId) || Boolean(data.clientName), {
    message: 'Pick a client or type a new client name.',
    path: ['clientId'],
  });
export type QuickAddJobActionInput = z.input<typeof quickAddSchema>;
/** The quick add row: client, job name, units, price per unit. Active at once, General job type, quote from the price. */
export async function quickAddJobAction(input: QuickAddJobActionInput) {
  return runAction(quickAddSchema, input, (data, ctx) => quickAddJob(ctx, data), {
    permission: 'job:manage',
  });
}

export type UpdateJobActionInput = z.input<typeof updateJobSchema>;
/** Edits a job. Prices go through `setJobPriceAction` and status through `setJobStatusAction`. */
export async function updateJobAction(input: UpdateJobActionInput) {
  return runAction(updateJobOperation.schema, input, updateJobOperation.run, { permission: 'job:manage' });
}

export async function setJobStatusAction(input: z.input<typeof statusSchema>) {
  return runAction(setJobStatusOperation.schema, input, setJobStatusOperation.run, {
    permission: 'job:manage',
  });
}

const bulkSchema = z.object({
  jobIds: z.array(uuid).min(1).max(500),
  status: jobStatus.optional(),
  ownerId: uuid.nullable().optional(),
  archived: z.boolean().optional(),
});
/** Bulk actions of the Jobs page. Jobs that cannot change are listed in `failed`. */
export async function bulkUpdateJobsAction(input: z.input<typeof bulkSchema>) {
  return runAction(
    bulkSchema,
    input,
    (data, ctx) =>
      bulkUpdateJobs(ctx, data.jobIds, {
        status: data.status,
        ownerId: data.ownerId,
        archived: data.archived,
      }),
    { permission: 'job:manage' },
  );
}

const duplicateSchema = z.object({
  jobId: uuid,
  name: z.string().trim().max(200).nullable().optional(),
  withPlans: z.boolean().optional(),
  startDate: nullableDate.optional(),
  dueDate: nullableDate.optional(),
});
/** "Copy this job". */
export async function duplicateJobAction(input: z.input<typeof duplicateSchema>) {
  return runAction(duplicateSchema, input, (data, ctx) => duplicateJob(ctx, data.jobId, data), {
    permission: 'job:manage',
  });
}

export async function archiveJobAction(input: z.input<typeof archiveSchema>) {
  return runAction(archiveJobOperation.schema, input, archiveJobOperation.run, { permission: 'job:manage' });
}

const jobIdSchema = z.object({ jobId: uuid });
const deleteJobSchema = z.object({ jobId: uuid, revalidate: z.boolean().optional() });
/**
 * Deletes a job. Pass `revalidate: false` when the person may be looking at that job's own page:
 * a revalidate would render that page again in the same answer, and it no longer exists, so the
 * screen would turn into "not found" before the client can move to the jobs list.
 */
export async function deleteJobAction(input: z.input<typeof deleteJobSchema>) {
  return runAction(deleteJobSchema, input, (data, ctx) => deleteJob(ctx, data.jobId), {
    permission: 'job:manage',
    revalidate: input?.revalidate !== false,
  });
}
export async function restoreJobAction(input: z.input<typeof jobIdSchema>) {
  return runAction(jobIdSchema, input, (data, ctx) => restoreJob(ctx, data.jobId), {
    permission: 'job:manage',
  });
}

export type SetJobPriceActionInput = z.input<typeof priceSchema>;
/** "From which day?" Adds or edits a dated price and restamps the open entries from that day. */
export async function setJobPriceAction(input: SetJobPriceActionInput) {
  return runAction(setJobPriceOperation.schema, input, setJobPriceOperation.run, {
    permission: 'revenue:manage',
  });
}

const priceIdSchema = z.object({ priceId: uuid });
export async function deleteJobPriceAction(input: z.input<typeof priceIdSchema>) {
  return runAction(priceIdSchema, input, (data, ctx) => deleteJobPrice(ctx, data.priceId), {
    permission: 'revenue:manage',
  });
}

const addLinkSchema = z.object({ jobId: uuid, link: jobLink });
export async function addJobLinkAction(input: z.input<typeof addLinkSchema>) {
  return runAction(addLinkSchema, input, (data, ctx) => addJobLink(ctx, data.jobId, data.link), {
    permission: 'job:manage',
  });
}

const linkProgramSchema = z.object({ jobId: uuid, programId: uuid, moveTypedUnits: z.boolean().optional() });
/** Links a KitStak program to the job (a `bills_to` edge plus its mirror), after the checks. */
export async function linkProgramAction(input: z.input<typeof linkProgramSchema>) {
  return runAction(
    linkProgramSchema,
    input,
    (data, ctx) => linkProgramToJob(ctx, data.jobId, data.programId, { moveTypedUnits: data.moveTypedUnits }),
    { permission: 'job:manage' },
  );
}

const linkIdSchema = z.object({ linkId: uuid });
export async function removeJobLinkAction(input: z.input<typeof linkIdSchema>) {
  return runAction(linkIdSchema, input, (data, ctx) => removeJobLink(ctx, data.linkId), {
    permission: 'job:manage',
  });
}

export type SavePlanActionInput = z.input<typeof savePlanSchema>;
/** Saves the quote or the budget of a job: totals, or lines whose sum is the totals. */
export async function savePlanAction(input: SavePlanActionInput) {
  return runAction(savePlanOperation.schema, input, savePlanOperation.run, { permission: 'plan:manage' });
}

/** "Make my own budget": copies the quote. */
export async function makeBudgetFromQuoteAction(input: z.input<typeof jobIdSchema>) {
  return runAction(jobIdSchema, input, (data, ctx) => makeBudgetFromQuote(ctx, data.jobId), {
    permission: 'plan:manage',
  });
}

const deletePlanSchema = z.object({ jobId: uuid, plan: planKind });
export async function deletePlanAction(input: z.input<typeof deletePlanSchema>) {
  return runAction(deletePlanSchema, input, (data, ctx) => deletePlan(ctx, data.jobId, data.plan), {
    permission: 'plan:manage',
  });
}

/** A note on a job or a client (the Activity tab composer). */
export async function addNoteAction(input: z.input<typeof noteSchema>) {
  return runAction(addNoteOperation.schema, input, addNoteOperation.run, { permission: 'production:log' });
}
