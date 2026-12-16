'use server';
/**
 * Close actions (docs/ledger/SPEC.md 4.10, 4.11): tick a warning, review the accrual, the month's
 * own tasks, Close and Reopen, and the close checklist template in Settings. The domain checks the
 * Ledger right of each.
 */
import { z } from 'zod';
import {
  addCloseTask,
  clearAccrualReview,
  closeMonth,
  removeCloseTask,
  reopenMonth,
  saveAccrualReview,
  setCloseTaskDone,
  tickCloseStep,
  type CloseResult,
} from '@/server/domain/close';
import { moveCloseTemplate, saveCloseTemplate, setCloseTemplateActive } from '@/server/domain/close-template';
import { parseMoney } from '@/lib/money';
import { runAction, type ActionResult } from './_action';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month.');
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');

function cents(value: string, path: (string | number)[]): bigint {
  const trimmed = value.trim();
  if (trimmed === '') return BigInt(0);
  const parsed = parseMoney(trimmed);
  if (parsed === null || parsed < BigInt(0))
    throw new z.ZodError([
      { code: 'custom', path, message: 'Type an amount, like 12,500.00.', input: value },
    ]);
  return parsed;
}

export async function tickCloseStepAction(input: {
  month: string;
  key: string;
  checked: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ month, key: z.string().max(40), checked: z.boolean() }),
    input,
    (data, ctx) => tickCloseStep(ctx, data.month, data.key, data.checked),
    { permission: 'period:close' },
  );
}

const accrualRow = z.object({
  customerId: z.uuid().nullable(),
  label: z.string().max(120),
  earned: z.string().max(24),
  billed: z.string().max(24),
});

export async function saveAccrualReviewAction(input: {
  month: string;
  rows: z.input<typeof accrualRow>[];
  note: string | null;
}): Promise<ActionResult<{ totalCents: string }>> {
  return runAction(
    z.object({ month, rows: z.array(accrualRow).max(200), note: z.string().max(500).nullable() }),
    input,
    async (data, ctx) => {
      const rows = data.rows.map((row, index) => ({
        customerId: row.customerId,
        label: row.label,
        earnedCents: cents(row.earned, ['rows', index, 'earned']),
        billedCents: cents(row.billed, ['rows', index, 'billed']),
      }));
      const review = await saveAccrualReview(ctx, data.month, { rows, note: data.note });
      return { totalCents: review.totalCents };
    },
    { permission: 'period:close' },
  );
}

export async function clearAccrualReviewAction(input: { month: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ month }), input, (data, ctx) => clearAccrualReview(ctx, data.month), {
    permission: 'period:close',
  });
}

export async function addCloseTaskAction(input: {
  month: string;
  title: string;
  ownerId: string | null;
  dueDate: string | null;
}): Promise<ActionResult<string>> {
  return runAction(
    z.object({ month, title: z.string().max(160), ownerId: z.uuid().nullable(), dueDate: iso.nullable() }),
    input,
    (data, ctx) => addCloseTask(ctx, data.month, data),
    { permission: 'period:close' },
  );
}

export async function setCloseTaskDoneAction(input: {
  id: string;
  done: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), done: z.boolean() }),
    input,
    (data, ctx) => setCloseTaskDone(ctx, data.id, data.done),
    { permission: 'money:read' },
  );
}

export async function removeCloseTaskAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => removeCloseTask(ctx, data.id), {
    permission: 'period:close',
  });
}

export async function closeMonthAction(input: { month: string }): Promise<ActionResult<CloseResult>> {
  return runAction(z.object({ month }), input, (data, ctx) => closeMonth(ctx, data.month), {
    permission: 'period:close',
  });
}

export async function reopenMonthAction(input: {
  month: string;
  reason: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ month, reason: z.string().max(500) }),
    input,
    (data, ctx) => reopenMonth(ctx, data.month, data.reason),
    { permission: 'period:reopen' },
  );
}

export async function saveCloseTemplateAction(input: {
  id: string | null;
  title: string;
  ownerId: string | null;
  dueDay: string;
}): Promise<ActionResult<string>> {
  return runAction(
    z.object({
      id: z.uuid().nullable(),
      title: z.string().max(160),
      ownerId: z.uuid().nullable(),
      dueDay: z.coerce.number().int('1 to 28.').min(1, '1 to 28.').max(28, '1 to 28.'),
    }),
    input,
    (data, ctx) =>
      saveCloseTemplate(ctx, data.id, { title: data.title, ownerId: data.ownerId, dueDay: data.dueDay }),
    { permission: 'settings:manage' },
  );
}

export async function setCloseTemplateActiveAction(input: {
  id: string;
  active: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), active: z.boolean() }),
    input,
    (data, ctx) => setCloseTemplateActive(ctx, data.id, data.active),
    { permission: 'settings:manage' },
  );
}

export async function moveCloseTemplateAction(input: {
  id: string;
  direction: 'up' | 'down';
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), direction: z.enum(['up', 'down']) }),
    input,
    (data, ctx) => moveCloseTemplate(ctx, data.id, data.direction),
    { permission: 'settings:manage' },
  );
}
