'use server';
import { z } from 'zod';
import { deleteTimeEntry, startTimer, stopTimer, updateTimeEntry } from '@/server/domain';
import { manualSchema, addManualTimeOperation } from '@/server/operations/time';
import { runAction } from './_action';
import { uuid } from './schemas';

const startSchema = z.object({ taskId: uuid, note: z.string().max(500).nullable().optional() });
export async function startTimerAction(input: z.input<typeof startSchema>) {
  return runAction(startSchema, input, (data, ctx) => startTimer(ctx, data.taskId, data.note), {
    permission: 'core.org.read',
  });
}

export async function stopTimerAction() {
  return runAction(z.object({}), {}, (_data, ctx) => stopTimer(ctx), { permission: 'core.org.read' });
}

export async function addManualTimeAction(input: z.input<typeof manualSchema>) {
  return runAction(addManualTimeOperation.schema, input, addManualTimeOperation.run, {
    permission: 'core.org.read',
  });
}

const updateSchema = z.object({
  entryId: uuid,
  minutes: z.number().int().min(1).max(1440).optional(),
  note: z.string().max(500).nullable().optional(),
  billable: z.boolean().optional(),
});
export async function updateTimeEntryAction(input: z.input<typeof updateSchema>) {
  return runAction(
    updateSchema,
    input,
    (data, ctx) => {
      const { entryId, ...patch } = data;
      return updateTimeEntry(ctx, entryId, patch);
    },
    { permission: 'core.org.read' },
  );
}

const idSchema = z.object({ entryId: uuid });
export async function deleteTimeEntryAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteTimeEntry(ctx, data.entryId), {
    permission: 'core.org.read',
  });
}
