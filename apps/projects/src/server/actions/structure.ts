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
  return runAction(createStatusOperation.schema, input, createStatusOperation.run, {
    permission: 'core.org.read',
  });
}
export async function updateStatusAction(input: z.input<typeof updateStatusSchema>) {
  return runAction(updateStatusOperation.schema, input, updateStatusOperation.run, {
    permission: 'core.org.read',
  });
}
const deleteStatusSchema = z.object({ statusId: uuid, moveToStatusId: uuid.optional() });
export async function deleteStatusAction(input: z.input<typeof deleteStatusSchema>) {
  return runAction(
    deleteStatusSchema,
    input,
    (data, ctx) => deleteStatus(ctx, data.statusId, data.moveToStatusId),
    { permission: 'core.org.read' },
  );
}

// Sections
export async function createSectionAction(input: z.input<typeof createSectionSchema>) {
  return runAction(createSectionOperation.schema, input, createSectionOperation.run, {
    permission: 'core.org.read',
  });
}
const updateSectionSchema = z.object({
  sectionId: uuid,
  patch: z.object({ name: name(80).optional(), position: rank.optional() }),
});
export async function updateSectionAction(input: z.input<typeof updateSectionSchema>) {
  return runAction(
    updateSectionSchema,
    input,
    (data, ctx) => updateSection(ctx, data.sectionId, data.patch),
    { permission: 'core.org.read' },
  );
}
const deleteSectionSchema = z.object({ sectionId: uuid, moveToSectionId: uuid.nullable().optional() });
export async function deleteSectionAction(input: z.input<typeof deleteSectionSchema>) {
  return runAction(
    deleteSectionSchema,
    input,
    (data, ctx) => deleteSection(ctx, data.sectionId, data.moveToSectionId),
    { permission: 'core.org.read' },
  );
}

// Labels
export async function createLabelAction(input: z.input<typeof createLabelSchema>) {
  return runAction(createLabelOperation.schema, input, createLabelOperation.run, {
    permission: 'core.org.read',
  });
}
const updateLabelSchema = z.object({
  labelId: uuid,
  patch: z.object({ name: name(40).optional(), color: color.optional() }),
});
export async function updateLabelAction(input: z.input<typeof updateLabelSchema>) {
  return runAction(updateLabelSchema, input, (data, ctx) => updateLabel(ctx, data.labelId, data.patch), {
    permission: 'core.org.read',
  });
}
const deleteLabelSchema = z.object({ labelId: uuid });
export async function deleteLabelAction(input: z.input<typeof deleteLabelSchema>) {
  return runAction(deleteLabelSchema, input, (data, ctx) => deleteLabel(ctx, data.labelId), {
    permission: 'core.org.read',
  });
}

// Custom fields
export async function createCustomFieldAction(input: z.input<typeof createFieldSchema>) {
  return runAction(createCustomFieldOperation.schema, input, createCustomFieldOperation.run, {
    permission: 'core.org.read',
  });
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
  return runAction(
    updateFieldSchema,
    input,
    (data, ctx) => updateCustomField(ctx, data.fieldId, data.patch),
    { permission: 'core.org.read' },
  );
}
const deleteFieldSchema = z.object({ fieldId: uuid });
export async function deleteCustomFieldAction(input: z.input<typeof deleteFieldSchema>) {
  return runAction(deleteFieldSchema, input, (data, ctx) => deleteCustomField(ctx, data.fieldId), {
    permission: 'core.org.read',
  });
}

// Milestones
export async function createMilestoneAction(input: z.input<typeof createMilestoneSchema>) {
  return runAction(createMilestoneOperation.schema, input, createMilestoneOperation.run, {
    permission: 'core.org.read',
  });
}
export async function updateMilestoneAction(input: z.input<typeof updateMilestoneSchema>) {
  return runAction(updateMilestoneOperation.schema, input, updateMilestoneOperation.run, {
    permission: 'core.org.read',
  });
}
const deleteMilestoneSchema = z.object({ milestoneId: uuid });
export async function deleteMilestoneAction(input: z.input<typeof deleteMilestoneSchema>) {
  return runAction(deleteMilestoneSchema, input, (data, ctx) => deleteMilestone(ctx, data.milestoneId), {
    permission: 'core.org.read',
  });
}
