'use server';
/**
 * Invoices from the other KitStak apps (docs/ledger/SPEC.md 9.3, 9.4): draft one from an approved
 * WMS bill, or from Pulse work not billed yet (the domain checks `invoice:write`); and Ledger work as
 * KitStak Projects tasks (collections follow ups and close tasks, SPEC 9.5).
 */
import { z } from 'zod';
import { draftFromPulse } from '@/server/domain/pulse-invoices';
import { draftFromProgram, periodRange, saveProgramBilling } from '@/server/domain/program-invoices';
import { makeCloseTaskInProjects, makeFollowUpTask, type MadeTask } from '@/server/domain/projects-tasks';
import { draftWmsBillNow, markWmsChangeHandled } from '@/server/domain/wms-bills';
import { invalid } from '@/server/errors';
import { runAction, type ActionResult } from './_action';

export async function draftFromWmsBillAction(input: { billId: string }): Promise<ActionResult<string>> {
  return runAction(
    z.object({ billId: z.string().min(1).max(64) }),
    input,
    async (data, ctx) => {
      const result = await draftWmsBillNow(ctx, data.billId);
      if (result.kind === 'skipped' || result.kind === 'deferred') throw invalid(result.reason);
      return result.invoiceId;
    },
    { permission: 'invoice:write' },
  );
}

/** "Mark handled" on a sent invoice whose WMS bill changed after sending. */
export async function markWmsChangeHandledAction(input: { invoiceId: string }): Promise<ActionResult<null>> {
  return runAction(
    z.object({ invoiceId: z.uuid() }),
    input,
    async (data, ctx) => {
      await markWmsChangeHandled(ctx, data.invoiceId);
      return null;
    },
    { permission: 'invoice:write' },
  );
}

export async function draftFromPulseAction(input: {
  customerId: string;
  jobIds: string[];
}): Promise<ActionResult<string>> {
  return runAction(
    z.object({ customerId: z.uuid(), jobIds: z.array(z.uuid()).max(200) }),
    input,
    (data, ctx) => draftFromPulse(ctx, data.customerId, data.jobIds),
    { permission: 'invoice:write' },
  );
}

const PERIOD = z.string().refine((period) => periodRange(period) !== null, 'Pick a period.');

export async function draftFromProgramAction(input: {
  programId: string;
  period: string;
}): Promise<ActionResult<string>> {
  return runAction(
    z.object({ programId: z.uuid(), period: PERIOD }),
    input,
    (data, ctx) => draftFromProgram(ctx, data.programId, data.period),
    { permission: 'invoice:write' },
  );
}

export async function saveProgramBillingAction(input: {
  programId: string;
  cadence: 'weekly' | 'monthly';
  weekday: number;
  customerId: string | null;
  active: boolean;
}): Promise<ActionResult<null>> {
  return runAction(
    z.object({
      programId: z.uuid(),
      cadence: z.enum(['weekly', 'monthly']),
      weekday: z.number().int().min(0).max(6),
      customerId: z.uuid().nullable(),
      active: z.boolean(),
    }),
    input,
    async (data, ctx) => {
      await saveProgramBilling(ctx, data.programId, {
        cadence: data.cadence,
        weekday: data.weekday,
        customerId: data.customerId,
        active: data.active,
      });
      return null;
    },
    { permission: 'invoice:write' },
  );
}

const projectsTask = z.object({
  projectId: z.uuid(),
  title: z.string().min(1).max(200),
  assigneeId: z.uuid().nullable(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.')
    .nullable(),
});

/** "Make a task" in Collections: a Projects task about one open invoice (SPEC 9.5). */
export async function makeFollowUpTaskAction(
  input: { invoiceId: string } & z.input<typeof projectsTask>,
): Promise<ActionResult<MadeTask>> {
  return runAction(
    projectsTask.extend({ invoiceId: z.uuid() }),
    input,
    (data, ctx) => makeFollowUpTask(ctx, data.invoiceId, data),
    { permission: 'collections:manage' },
  );
}

/** A close task as a Projects task (SPEC 9.5). */
export async function makeCloseTaskInProjectsAction(
  input: { closeTaskId: string } & z.input<typeof projectsTask>,
): Promise<ActionResult<MadeTask>> {
  return runAction(
    projectsTask.extend({ closeTaskId: z.uuid() }),
    input,
    (data, ctx) => makeCloseTaskInProjects(ctx, data.closeTaskId, data),
    { permission: 'period:close' },
  );
}
