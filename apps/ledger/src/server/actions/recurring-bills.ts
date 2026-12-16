'use server';
/**
 * Recurring bill actions (docs/integration/OVERHEAD.md 4): save, pause or resume, and make the due
 * drafts now. The domain checks `bill:enter`. Amounts arrive as typed text ("2,500.00") and are
 * parsed here. Nothing here sends email, approves or posts: each run is a draft bill.
 */
import { z } from 'zod';
import {
  runRecurringBillsNow,
  saveRecurringBill,
  setRecurringBillActive,
  type RecurringBillRunResult,
} from '@/server/domain/recurring-bills';
import { parseMoney } from '@/lib/money';
import { runAction, type ActionResult } from './_action';

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');

const lineSchema = z.object({
  description: z.string().trim().max(500),
  accountId: z.uuid('Pick an account.'),
  amount: z.string().trim().min(1, 'Type an amount, like 2500.00.').max(24),
});

const recurringBillSchema = z.object({
  id: z.uuid().nullable(),
  version: z.number().int().min(0).nullable(),
  vendorId: z.uuid('Pick the vendor who sends the bill.'),
  name: z.string().trim().min(1, 'Give it a name, like Rent.').max(200),
  cadence: z.enum(['weekly', 'monthly', 'quarterly']),
  weekday: z.number().int().min(0).max(6).nullable(),
  dayOfMonth: z.number().int().min(1).max(28).nullable(),
  lastDay: z.boolean(),
  monthOfQuarter: z.number().int().min(1).max(3).nullable(),
  startDate: iso,
  endDate: iso.nullable(),
  termsId: z.uuid().nullable(),
  memo: z
    .string()
    .trim()
    .max(2000)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null)),
  lines: z.array(lineSchema).min(1, 'Add a line.').max(300),
});

export async function saveRecurringBillAction(
  input: z.input<typeof recurringBillSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(
    recurringBillSchema,
    input,
    async (data, ctx) => {
      const { id, version, lines, ...rest } = data;
      const parsed = lines.map((line, index) => {
        const cents = parseMoney(line.amount);
        if (cents === null || cents < BigInt(0))
          throw new z.ZodError([
            {
              code: 'custom',
              path: ['lines', index, 'amount'],
              message: 'Type an amount, like 2500.00.',
              input: line.amount,
            },
          ]);
        return { description: line.description, accountId: line.accountId, amountCents: cents };
      });
      return { id: await saveRecurringBill(ctx, id, { ...rest, lines: parsed }, version) };
    },
    { permission: 'bill:enter' },
  );
}

export async function setRecurringBillActiveAction(input: {
  id: string;
  active: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), active: z.boolean() }),
    input,
    (data, ctx) => setRecurringBillActive(ctx, data.id, data.active),
    { permission: 'bill:enter' },
  );
}

export async function runRecurringBillsNowAction(): Promise<ActionResult<RecurringBillRunResult>> {
  return runAction(z.object({}), {}, (_data, ctx) => runRecurringBillsNow(ctx), { permission: 'bill:enter' });
}
