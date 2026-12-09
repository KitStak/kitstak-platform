'use server';
import { z } from 'zod';
import {
  deleteCustomField,
  deleteLabel,
  deleteMilestone,
  deleteSection,
  deleteStatus,
  updateCustomField,
  updateLabel,
  updateSection,
} from '@/server/domain';
import {
  createStatusSchema,
  updateStatusSchema,
  createSectionSchema,
  createLabelSchema,
  fieldConfig,
  createFieldSchema,
  createMilestoneSchema,
  updateMilestoneSchema,
  createStatusOperation,
  updateStatusOperation,
  createSectionOperation,
  createLabelOperation,
  createCustomFieldOperation,
  createMilestoneOperation,
  updateMilestoneOperation,
} from '@/server/operations/structure';
import { runAction } from './_action';
import { color, name, rank, uuid } from './schemas';

// Statuses
export async function createStatusAction(input: z.input<typeof createStatusSchema>) {
  return runAction(createStatusOperation.schema, input, createStatusOperation.run);
}
export async function updateStatusAction(input: z.input<typeof updateStatusSchema>) {
  return runAction(updateStatusOperation.schema, input, updateStatusOperation.run);
}
const deleteStatusSchema = z.object({ statusId: uuid, moveToStatusId: uuid.optional() });
export async function deleteStatusAction(input: z.input<typeof deleteStatusSchema>) {
  return runAction(deleteStatusSchema, input, (data, ctx) =>
    deleteStatus(ctx, data.statusId, data.moveToStatusId),
  );
}

// Sections
export async function createSectionAction(input: z.input<typeof createSectionSchema>) {
  return runAction(createSectionOperation.schema, input, createSectionOperation.run);
}
const updateSectionSchema = z.object({
  sectionId: uuid,
  patch: z.object({ name: name(80).optional(), position: rank.optional() }),
});
export async function updateSectionAction(input: z.input<typeof updateSectionSchema>) {
  return runAction(updateSectionSchema, input, (data, ctx) => updateSection(ctx, data.sectionId, data.patch));
}
const deleteSectionSchema = z.object({ sectionId: uuid, moveToSectionId: uuid.nullable().optional() });
export async function deleteSectionAction(input: z.input<typeof deleteSectionSchema>) {
  return runAction(deleteSectionSchema, input, (data, ctx) =>
    deleteSection(ctx, data.sectionId, data.moveToSectionId),
  );
}

// Labels
export async function createLabelAction(input: z.input<typeof createLabelSchema>) {
  return runAction(createLabelOperation.schema, input, createLabelOperation.run);
}
const updateLabelSchema = z.object({
  labelId: uuid,
  patch: z.object({ name: name(40).optional(), color: color.optional() }),
});
export async function updateLabelAction(input: z.input<typeof updateLabelSchema>) {
  return runAction(updateLabelSchema, input, (data, ctx) => updateLabel(ctx, data.labelId, data.patch));
}
const deleteLabelSchema = z.object({ labelId: uuid });
export async function deleteLabelAction(input: z.input<typeof deleteLabelSchema>) {
  return runAction(deleteLabelSchema, input, (data, ctx) => deleteLabel(ctx, data.labelId));
}

// Custom fields
export async function createCustomFieldAction(input: z.input<typeof createFieldSchema>) {
  return runAction(createCustomFieldOperation.schema, input, createCustomFieldOperation.run);
}
const updateFieldSchema = z.object({
  fieldId: uuid,
  patch: z.object({
    name: name(80).optional(),
    config: fieldConfig,
    description: z.string().max(500).nullable().optional(),
    required: z.boolean().optional(),
    position: rank.optional(),
  }),
});
export async function updateCustomFieldAction(input: z.input<typeof updateFieldSchema>) {
  return runAction(updateFieldSchema, input, (data, ctx) => updateCustomField(ctx, data.fieldId, data.patch));
}
const deleteFieldSchema = z.object({ fieldId: uuid });
export async function deleteCustomFieldAction(input: z.input<typeof deleteFieldSchema>) {
  return runAction(deleteFieldSchema, input, (data, ctx) => deleteCustomField(ctx, data.fieldId));
}

// Milestones
export async function createMilestoneAction(input: z.input<typeof createMilestoneSchema>) {
  return runAction(createMilestoneOperation.schema, input, createMilestoneOperation.run);
}
export async function updateMilestoneAction(input: z.input<typeof updateMilestoneSchema>) {
  return runAction(updateMilestoneOperation.schema, input, updateMilestoneOperation.run);
}
const deleteMilestoneSchema = z.object({ milestoneId: uuid });
export async function deleteMilestoneAction(input: z.input<typeof deleteMilestoneSchema>) {
  return runAction(deleteMilestoneSchema, input, (data, ctx) => deleteMilestone(ctx, data.milestoneId));
}
