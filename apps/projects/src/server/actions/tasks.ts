'use server';
/** Task mutations for the client. Each returns ActionResult<T> (see _action.ts). */
import { z } from 'zod';
import {
  addTaskLabel,
  bulkUpdateTasks,
  deleteTasks,
  duplicateTask,
  moveTaskToProject,
  removeDependency,
  removeTaskLabel,
  restoreTasks,
  setWatching,
} from '@/server/domain';
import {
  createSchema,
  subtaskSchema,
  patchSchema,
  updateSchema,
  moveSchema,
  labelsSchema,
  depSchema,
  doneSchema,
  createTaskOperation,
  createSubtaskOperation,
  updateTaskOperation,
  moveTaskOperation,
  setTaskLabelsOperation,
  addDependencyOperation,
  setTaskDoneOperation,
} from '@/server/operations/tasks';
import { runAction } from './_action';
import { uuid } from './schemas';

/**
 * Task edits that every view applies optimistically and refetches on its own (use-task-mutations,
 * use-task-ops, task-row, use-complete-task, task-properties, watchers). They skip the app layout
 * re-render, which made each save wait for the whole page to render again (F-44, KS-25).
 */
const edit = (name: string) => ({ name, revalidate: false }) as const;

export type CreateTaskActionInput = z.input<typeof createSchema>;
export async function createTaskAction(input: CreateTaskActionInput) {
  return runAction(createTaskOperation.schema, input, createTaskOperation.run, {
    permission: 'task:create',
    name: 'createTask',
  });
}

export async function createSubtaskAction(input: z.input<typeof subtaskSchema>) {
  return runAction(createSubtaskOperation.schema, input, createSubtaskOperation.run, {
    permission: 'task:create',
    name: 'createSubtask',
  });
}

export type TaskPatch = z.input<typeof patchSchema>;

export async function updateTaskAction(input: z.input<typeof updateSchema>) {
  return runAction(updateTaskOperation.schema, input, updateTaskOperation.run, {
    ...edit('updateTask'),
    permission: 'task:update',
  });
}

const bulkSchema = z.object({
  taskIds: z.array(uuid).min(1).max(500),
  patch: patchSchema.extend({
    addLabelIds: z.array(uuid).optional(),
    removeLabelIds: z.array(uuid).optional(),
  }),
});
export async function bulkUpdateTasksAction(input: z.input<typeof bulkSchema>) {
  return runAction(bulkSchema, input, (data, ctx) => bulkUpdateTasks(ctx, data.taskIds, data.patch), {
    ...edit('bulkUpdateTasks'),
    permission: 'task:update',
  });
}

export type MoveTaskActionInput = z.input<typeof moveSchema>;
export async function moveTaskAction(input: MoveTaskActionInput) {
  return runAction(moveTaskOperation.schema, input, moveTaskOperation.run, {
    ...edit('moveTask'),
    permission: 'task:update',
  });
}

const moveProjectSchema = z.object({ taskId: uuid, projectId: uuid, statusId: uuid.optional() });
export async function moveTaskToProjectAction(input: z.input<typeof moveProjectSchema>) {
  return runAction(
    moveProjectSchema,
    input,
    (data, ctx) => moveTaskToProject(ctx, data.taskId, data.projectId, { statusId: data.statusId }),
    { permission: 'core.org.read', name: 'moveTaskToProject' },
  );
}

const duplicateSchema = z.object({
  taskId: uuid,
  includeSubtasks: z.boolean().optional(),
  title: z.string().max(500).optional(),
});
export async function duplicateTaskAction(input: z.input<typeof duplicateSchema>) {
  return runAction(duplicateSchema, input, (data, ctx) => duplicateTask(ctx, data.taskId, data), {
    permission: 'task:create',
    name: 'duplicateTask',
  });
}

const idsSchema = z.object({ taskIds: z.array(uuid).min(1).max(500) });
/** Soft delete; returns every id removed (incl. subtasks) — pass them to restoreTasksAction for Undo. */
export async function deleteTasksAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => deleteTasks(ctx, data.taskIds), {
    permission: 'core.org.read',
    name: 'deleteTasks',
  });
}
export async function restoreTasksAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => restoreTasks(ctx, data.taskIds), {
    permission: 'core.org.read',
    name: 'restoreTasks',
  });
}

export async function setTaskLabelsAction(input: z.input<typeof labelsSchema>) {
  return runAction(setTaskLabelsOperation.schema, input, setTaskLabelsOperation.run, {
    ...edit('setTaskLabels'),
    permission: 'task:update',
  });
}

const labelSchema = z.object({ taskId: uuid, labelId: uuid, on: z.boolean() });
export async function toggleTaskLabelAction(input: z.input<typeof labelSchema>) {
  return runAction(
    labelSchema,
    input,
    (data, ctx) =>
      data.on
        ? addTaskLabel(ctx, data.taskId, data.labelId)
        : removeTaskLabel(ctx, data.taskId, data.labelId),
    { permission: 'task:update', name: 'toggleTaskLabel' },
  );
}

export async function addDependencyAction(input: z.input<typeof depSchema>) {
  return runAction(addDependencyOperation.schema, input, addDependencyOperation.run, {
    permission: 'core.org.read',
    name: 'addDependency',
  });
}

const removeDepSchema = z.object({ dependencyId: uuid });
export async function removeDependencyAction(input: z.input<typeof removeDepSchema>) {
  return runAction(removeDepSchema, input, (data, ctx) => removeDependency(ctx, data.dependencyId), {
    permission: 'core.org.read',
    name: 'removeDependency',
  });
}

const watchSchema = z.object({ taskId: uuid, watching: z.boolean(), userId: uuid.optional() });
export async function setWatchingAction(input: z.input<typeof watchSchema>) {
  return runAction(
    watchSchema,
    input,
    (data, ctx) => setWatching(ctx, data.taskId, data.watching, data.userId),
    { ...edit('setWatching'), permission: 'project:read' },
  );
}

/** Checkbox complete/reopen without knowing the project's statuses. */
export async function setTaskDoneAction(input: z.input<typeof doneSchema>) {
  return runAction(setTaskDoneOperation.schema, input, setTaskDoneOperation.run, {
    ...edit('setTaskDone'),
    permission: 'task:update',
  });
}
