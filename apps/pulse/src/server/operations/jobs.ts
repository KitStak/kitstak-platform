/** The jobs operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  addNote,
  archiveJob,
  createJob,
  savePlan,
  setJobPrice,
  setJobStatus,
  updateJob,
} from '@/server/domain';
import {
  bp,
  code,
  isoDate,
  jobKind,
  jobLink,
  jobStatus,
  materialMethod,
  name,
  nullableDate,
  pace,
  partsOwner,
  planInput,
  planKind,
  positiveCents,
  pricingModel,
  quantity,
  revenueSource,
  rateCents,
  text,
  unitPrice,
  usualCrew,
  uuid,
  version,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const jobFields = {
  number: code.nullable().optional(),
  name: name(200),
  clientId: uuid.nullable().optional(),
  clientName: z.string().trim().max(200).nullable().optional(),
  jobTypeId: uuid.nullable().optional(),
  siteId: uuid.nullable().optional(),
  kind: jobKind.optional(),
  status: jobStatus.optional(),
  pricingModel: pricingModel.optional(),
  revenueSource: revenueSource.optional(),
  unitLabel: z.string().trim().max(30).nullable().optional(),
  plannedUnits: quantity.optional(),
  unitPrice: unitPrice.nullable().optional(),
  fixedPriceCents: positiveCents.nullable().optional(),
  billRateCents: rateCents.nullable().optional(),
  materialMethod: materialMethod.optional(),
  materialCostPerUnit: unitPrice.optional(),
  partsOwner: partsOwner.nullable().optional(),
  defaultLaborClassId: uuid.nullable().optional(),
  usualCrew: usualCrew.optional(),
  standardUph: pace.nullable().optional(),
  targetMarginBp: bp.nullable().optional(),
  startDate: nullableDate.optional(),
  dueDate: nullableDate.optional(),
  completedDate: nullableDate.optional(),
  poNumber: text(80).nullable().optional(),
  ownerId: uuid.nullable().optional(),
  description: text(5000).nullable().optional(),
  kitSku: text(80).nullable().optional(),
  kitName: text(200).nullable().optional(),
  pinnedNote: text(1000).nullable().optional(),
};
export const createJobSchema = z
  .object({
    ...jobFields,
    createClient: z.boolean().optional(),
    quote: planInput.nullable().optional(),
    budget: planInput.nullable().optional(),
    links: z.array(jobLink).max(10).optional(),
    linkProgramId: uuid.nullable().optional(),
  })
  .refine((data) => Boolean(data.clientId) || Boolean(data.clientName), {
    message: 'Pick a client or type a new client name.',
    path: ['clientId'],
  });
export const jobPatch = z
  .object(jobFields)
  .omit({
    clientName: true,
    status: true,
    unitPrice: true,
    billRateCents: true,
    materialCostPerUnit: true,
    completedDate: true,
  })
  .partial();
export const updateJobSchema = z.object({ jobId: uuid, patch: jobPatch, version });
export const statusSchema = z.object({
  jobId: uuid,
  status: jobStatus,
  completedDate: nullableDate.optional(),
  version,
});
export const archiveSchema = z.object({ jobId: uuid, archived: z.boolean().optional() });
export const priceSchema = z.object({
  jobId: uuid,
  effectiveFrom: isoDate.nullable().optional(),
  unitPrice: unitPrice.nullable().optional(),
  billRateCents: rateCents.nullable().optional(),
  materialCostPerUnit: unitPrice.optional(),
  note: text(500).nullable().optional(),
});
export const savePlanSchema = z.object({ jobId: uuid, plan: planKind, input: planInput });
export const noteSchema = z.object({
  jobId: uuid.nullable().optional(),
  clientId: uuid.nullable().optional(),
  body: z.string().trim().min(1, 'Write a note first.').max(4000),
});

export const createJobOperation = operation(createJobSchema, (data, ctx) =>
  createJob(ctx, data, { guardLookAlike: true }),
);

export const updateJobOperation = operation(updateJobSchema, (data, ctx) =>
  updateJob(ctx, data.jobId, data.patch, data.version),
);

export const setJobStatusOperation = operation(statusSchema, (data, ctx) =>
  setJobStatus(ctx, data.jobId, data.status, { completedDate: data.completedDate, version: data.version }),
);

export const archiveJobOperation = operation(archiveSchema, (data, ctx) =>
  archiveJob(ctx, data.jobId, data.archived ?? true),
);

export const setJobPriceOperation = operation(priceSchema, (data, ctx) => setJobPrice(ctx, data.jobId, data));

export const savePlanOperation = operation(savePlanSchema, (data, ctx) =>
  savePlan(ctx, data.jobId, data.plan, data.input),
);

export const addNoteOperation = operation(noteSchema, (data, ctx) => addNote(ctx, data));
