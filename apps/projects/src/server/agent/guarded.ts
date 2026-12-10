/**
 * Operations with an extra check for a platform API token, where the screen's own checks leave room
 * that a script should not have: text that could not be brought back, and links to records the owner
 * cannot open. They run inside the write's transaction, so the check and the write see the same rows.
 */
import 'server-only';
import { requireProject, requireTask } from '@/server/domain';
import { requireProgram } from '@/server/domain/programs';
import type { DomainContext } from '@/server/domain/_shared';
import { DomainError } from '@/server/errors';
import { operation } from '@/server/operations/_operation';
import { linkRecordOperation } from '@/server/operations/program-links';
import { updateProgramOperation } from '@/server/operations/programs';
import { updateProjectOperation } from '@/server/operations/projects';
import { updateTaskOperation } from '@/server/operations/tasks';
import { sanitizeRichText } from '@/server/sanitize';

/**
 * Activity does not keep the text of a description, so replacing one could not be undone (W7). A token
 * may fill an empty one.
 */
function assertFillsOnly(current: string | null, next: string | null | undefined): void {
  if (next === undefined || !current?.trim() || next === current) return;
  throw new DomainError(
    'FORBIDDEN',
    'An API token cannot replace a description that is already there. Add a comment, or change it in Projects.',
  );
}

export const guardedUpdateTask = operation(updateTaskOperation.schema, async (data, ctx) => {
  const { task } = await requireTask(ctx, data.taskId, 'task:update');
  assertFillsOnly(task.description, data.patch.description);
  return updateTaskOperation.run(data, ctx);
});

export const guardedUpdateProject = operation(updateProjectOperation.schema, async (data, ctx) => {
  const { project } = await requireProject(ctx, { id: data.projectId }, 'project:update');
  assertFillsOnly(project.description, data.patch.description);
  return updateProjectOperation.run(data, ctx);
});

export const guardedUpdateProgram = operation(updateProgramOperation.schema, async (data, ctx) => {
  const { program } = await requireProgram(ctx, data.key, 'project:update');
  assertFillsOnly(program.description, data.patch.description);
  const { description } = data.patch;
  return updateProgramOperation.run(
    {
      ...data,
      patch: {
        ...data.patch,
        ...(description !== undefined && { description: sanitizeRichText(description) }),
      },
    },
    ctx,
  );
});

type LinkSide = { readonly type: string; readonly id: string };

/** Both Projects sides must be open to the owner: the answer names the other side. */
async function assertCanOpen(ctx: DomainContext, side: LinkSide): Promise<void> {
  if (!side.type.startsWith('pm_')) return;
  if (side.type === 'pm_program') await requireProgram(ctx, { id: side.id }, 'project:update');
  else if (side.type === 'pm_project') await requireProject(ctx, { id: side.id }, 'project:update');
  else if (side.type === 'pm_task' || side.type === 'pm_build')
    await requireTask(ctx, side.id, 'task:update');
  else throw new DomainError('FORBIDDEN', 'An API token cannot link a variant. Do that in Projects.');
}

export const guardedLinkRecord = operation(linkRecordOperation.schema, async (data, ctx) => {
  await assertCanOpen(ctx, data.from);
  await assertCanOpen(ctx, data.to);
  return linkRecordOperation.run(data, ctx);
});
