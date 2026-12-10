/** The structure operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createCustomField,
  createLabel,
  createMilestone,
  createSection,
  createStatus,
  updateMilestone,
  updateStatus,
} from '@/server/domain';
import {
  color,
  customFieldType,
  jsonObject,
  name,
  nullableDate,
  rank,
  statusCategory,
  uuid,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const createStatusSchema = z.object({
  projectId: uuid,
  name: name(80),
  category: statusCategory,
  color: color.optional(),
  wipLimit: z.number().int().min(1).max(999).nullable().optional(),
  position: rank.optional(),
});
export const updateStatusSchema = z.object({
  statusId: uuid,
  patch: z.object({
    name: name(80).optional(),
    category: statusCategory.optional(),
    color: color.optional(),
    wipLimit: z.number().int().min(1).max(999).nullable().optional(),
    position: rank.optional(),
    isDefault: z.boolean().optional(),
  }),
});
export const createSectionSchema = z.object({ projectId: uuid, name: name(80), position: rank.optional() });
export const createLabelSchema = z.object({
  projectId: uuid.nullable(),
  name: name(40),
  color: color.optional(),
});
export const fieldConfig = jsonObject.optional();
export const createFieldSchema = z.object({
  projectId: uuid.nullable(),
  name: name(80),
  type: customFieldType,
  config: fieldConfig,
  description: z.string().max(500).nullable().optional(),
  required: z.boolean().optional(),
});
export const createMilestoneSchema = z.object({
  projectId: uuid,
  name: name(120),
  description: z.string().max(2000).nullable().optional(),
  dueDate: nullableDate.optional(),
});
export const updateMilestoneSchema = z.object({
  milestoneId: uuid,
  patch: z.object({
    name: name(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    dueDate: nullableDate.optional(),
    completed: z.boolean().optional(),
    position: rank.optional(),
  }),
});

export const createStatusOperation = operation(createStatusSchema, (data, ctx) =>
  createStatus(ctx, data.projectId, data),
);

export const updateStatusOperation = operation(updateStatusSchema, (data, ctx) =>
  updateStatus(ctx, data.statusId, data.patch),
);

export const createSectionOperation = operation(createSectionSchema, (data, ctx) =>
  createSection(ctx, data.projectId, data),
);

export const createLabelOperation = operation(createLabelSchema, (data, ctx) => createLabel(ctx, data));

export const createCustomFieldOperation = operation(createFieldSchema, (data, ctx) =>
  createCustomField(ctx, data),
);

export const createMilestoneOperation = operation(createMilestoneSchema, (data, ctx) =>
  createMilestone(ctx, data.projectId, data),
);

export const updateMilestoneOperation = operation(updateMilestoneSchema, (data, ctx) =>
  updateMilestone(ctx, data.milestoneId, data.patch),
);
