'use server';
/**
 * Invoices from the other KitStak apps (docs/ledger/SPEC.md 9.3, 9.4): draft one from an approved
 * WMS bill, or from Pulse work not billed yet (the domain checks `invoice:write`); and Ledger work as
 * KitStak Projects tasks (collections follow ups and close tasks, SPEC 9.5).
 */
import { z } from 'zod';
import { draftFromPulse } from '@/server/domain/pulse-invoices';
import { makeCloseTaskInProjects, makeFollowUpTask, type MadeTask } from '@/server/domain/projects-tasks';
import { draftWmsBillNow } from '@/server/domain/wms-bills';
import { invalid } from '@/server/errors';
import { runAction, type ActionResult } from './_action';

export async function draftFromWmsBillAction(input: { billId: string }): Promise<ActionResult<string>> {
  return runAction(z.object({ billId: z.string().min(1).max(64) }), input, async (data, ctx) => {
    const result = await draftWmsBillNow(ctx, data.billId);
    if (result.kind === 'skipped') throw invalid(result.reason);
    return result.invoiceId;
  });
}

export async function draftFromPulseAction(input: { customerId: string; jobIds: string[] }): Promise<ActionResult<string>> {
  return runAction(z.object({ customerId: z.uuid(), jobIds: z.array(z.uuid()).max(200) }), input, (data, ctx) => draftFromPulse(ctx, data.customerId, data.jobIds));
}

const projectsTask = z.object({
  projectId: z.uuid(),
  title: z.string().min(1).max(200),
  assigneeId: z.uuid().nullable(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.').nullable(),
});

/** "Make a task" in Collections: a Projects task about one open invoice (SPEC 9.5). */
export async function makeFollowUpTaskAction(input: { invoiceId: string } & z.input<typeof projectsTask>): Promise<ActionResult<MadeTask>> {
  return runAction(projectsTask.extend({ invoiceId: z.uuid() }), input, (data, ctx) => makeFollowUpTask(ctx, data.invoiceId, data));
}

/** A close task as a Projects task (SPEC 9.5). */
export async function makeCloseTaskInProjectsAction(input: { closeTaskId: string } & z.input<typeof projectsTask>): Promise<ActionResult<MadeTask>> {
  return runAction(projectsTask.extend({ closeTaskId: z.uuid() }), input, (data, ctx) => makeCloseTaskInProjects(ctx, data.closeTaskId, data));
}
