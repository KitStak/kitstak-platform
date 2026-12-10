/** The tasks operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  addDependency,
  createSubtask,
  createTask,
  moveTask,
  setTaskDone,
  setTaskLabels,
  updateTask,
} from '@/server/domain';
import {
  customFieldValues,
  dependencyKind,
  name,
  nullableDate,
  placement,
  priority,
  recurrence,
  richText,
  uuid,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const taskFields = {
  title: name(500),
  description: richText.optional(),
  statusId: uuid.nullable().optional(),
  sectionId: uuid.nullable().optional(),
  priority: priority.optional(),
  assigneeId: uuid.nullable().optional(),
  startDate: nullableDate.optional(),
  dueDate: nullableDate.optional(),
  estimatePoints: z.number().int().min(0).max(1000).nullable().optional(),
  estimateMinutes: z.number().int().min(0).max(100_000).nullable().optional(),
  milestoneId: uuid.nullable().optional(),
  isMilestone: z.boolean().optional(),
  labelIds: z.array(uuid).max(50).optional(),
  customFields: customFieldValues.optional(),
  recurrence: recurrence.optional(),
  watcherIds: z.array(uuid).max(50).optional(),
};
export const createSchema = z.object({
  projectId: uuid,
  parentTaskId: uuid.nullable().optional(),
  ...taskFields,
  ...placement,
});
export const subtaskSchema = z.object({ parentTaskId: uuid, ...taskFields, ...placement });
export const patchSchema = z.object({
  title: name(500).optional(),
  description: richText.optional(),
  statusId: uuid.optional(),
  sectionId: uuid.nullable().optional(),
  priority: priority.optional(),
  assigneeId: uuid.nullable().optional(),
  reporterId: uuid.nullable().optional(),
  startDate: nullableDate.optional(),
  dueDate: nullableDate.optional(),
  estimatePoints: z.number().int().min(0).max(1000).nullable().optional(),
  estimateMinutes: z.number().int().min(0).max(100_000).nullable().optional(),
  milestoneId: uuid.nullable().optional(),
  isMilestone: z.boolean().optional(),
  customFields: customFieldValues.optional(),
  recurrence: recurrence.optional(),
});
export const updateSchema = z.object({ taskId: uuid, patch: patchSchema });
export const moveSchema = z.object({
  taskId: uuid,
  statusId: uuid.optional(),
  sectionId: uuid.nullable().optional(),
  parentTaskId: uuid.nullable().optional(),
  ...placement,
});
export const labelsSchema = z.object({ taskId: uuid, labelIds: z.array(uuid).max(50) });
export const depSchema = z.object({
  blockingTaskId: uuid,
  blockedTaskId: uuid,
  kind: dependencyKind.optional(),
  lagDays: z.number().int().min(-365).max(365).optional(),
});
export const doneSchema = z.object({ taskId: uuid, done: z.boolean() });

export const createTaskOperation = operation(createSchema, (data, ctx) => createTask(ctx, data));

export const createSubtaskOperation = operation(subtaskSchema, (data, ctx) => {
  const { parentTaskId, ...rest } = data;
  return createSubtask(ctx, parentTaskId, rest);
});

export const updateTaskOperation = operation(updateSchema, (data, ctx) =>
  updateTask(ctx, data.taskId, data.patch),
);

export const moveTaskOperation = operation(moveSchema, (data, ctx) => {
  const { taskId, ...rest } = data;
  return moveTask(ctx, taskId, rest);
});

export const setTaskLabelsOperation = operation(labelsSchema, (data, ctx) =>
  setTaskLabels(ctx, data.taskId, data.labelIds),
);

export const addDependencyOperation = operation(depSchema, (data, ctx) => addDependency(ctx, data));

export const setTaskDoneOperation = operation(doneSchema, (data, ctx) =>
  setTaskDone(ctx, data.taskId, data.done),
);
