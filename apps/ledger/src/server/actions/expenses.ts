'use server';
/**
 * Expense actions (docs/ledger/SPEC.md 4.8, 6): enter, save, send for approval, take back, delete,
 * approve, send back, void, pay people back and void that payment, and remove a receipt. The
 * receipt limit lives with the other approval settings (actions/bills.ts). The domain checks the Ledger right of each. Amounts arrive as typed text
 * ("1,234.50") and are parsed here.
 */
import { z } from 'zod';
import {
  createExpense,
  deleteExpenseDraft,
  submitExpense,
  updateExpense,
  withdrawExpense,
  type ExpenseInput,
  type SavedExpense,
} from '@/server/domain/expenses';
import { approveExpense, rejectExpense, voidExpense } from '@/server/domain/expense-approval';
import {
  payReimbursements,
  REIMBURSEMENT_METHODS,
  voidReimbursementPayment,
  type PayBackResult,
} from '@/server/domain/reimbursements';
import { removeExpenseFile } from '@/server/domain/attachments';
import { parseMoney, type Cents } from '@/lib/money';
import { runAction, type ActionResult } from './_action';

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));

function money(value: string, path: (string | number)[]): Cents {
  const cents = parseMoney(value);
  if (cents === null || cents < BigInt(0))
    throw new z.ZodError([{ code: 'custom', path, message: 'Type an amount, like 86.40.', input: value }]);
  return cents;
}

const lineSchema = z.object({
  accountId: z.string().trim(),
  amount: z.string().trim().max(24),
  customerId: z.uuid().nullable().optional(),
  pulseJobId: z.uuid().nullable().optional(),
  memo: text(500),
});

const expenseFields = z.object({
  kind: z.enum(['card', 'reimbursement']),
  spentOn: iso,
  merchant: text(120),
  paidFromAccountId: z.uuid().nullable().optional(),
  amount: z.string().trim().max(24),
  memo: text(2000),
  lines: z.array(lineSchema).max(50),
  attachmentIds: z.array(z.uuid()).max(20).optional(),
  submit: z.boolean().optional(),
  approverId: z.uuid().nullable().optional(),
  /** Miles driven: the server works out the amount and the line. */
  mileage: z
    .object({
      miles: z.string().trim().min(1, 'Type the miles.').max(12),
      tripFrom: text(200),
      tripTo: text(200),
    })
    .nullable()
    .optional(),
});

/** A receipt expense needs an amount and a category; a mileage one gets both from the server. */
const receiptOrMiles = (
  data: { mileage?: unknown; amount: string; lines: readonly unknown[] },
  check: z.core.$RefinementCtx,
) => {
  if (data.mileage) return;
  if (!data.amount)
    check.addIssue({ code: 'custom', path: ['amount'], message: 'Type the amount on the receipt.' });
  if (data.lines.length === 0)
    check.addIssue({ code: 'custom', path: ['lines'], message: 'Pick a category.' });
};

const expenseSchema = expenseFields.superRefine(receiptOrMiles);

function toInput(data: z.output<typeof expenseSchema>): ExpenseInput {
  if (data.mileage) {
    return {
      kind: 'reimbursement',
      spentOn: data.spentOn,
      merchant: null,
      paidFromAccountId: null,
      amountCents: BigInt(0),
      memo: data.memo,
      attachmentIds: data.attachmentIds ?? [],
      lines: data.lines.slice(0, 1).map((line) => ({
        accountId: line.accountId,
        amountCents: BigInt(0),
        customerId: line.customerId ?? null,
        pulseJobId: null,
        memo: null,
      })),
      mileage: { miles: data.mileage.miles, tripFrom: data.mileage.tripFrom, tripTo: data.mileage.tripTo },
    };
  }
  return {
    kind: data.kind,
    spentOn: data.spentOn,
    merchant: data.merchant,
    paidFromAccountId: data.kind === 'card' ? (data.paidFromAccountId ?? null) : null,
    amountCents: money(data.amount, ['amount']),
    memo: data.memo,
    attachmentIds: data.attachmentIds ?? [],
    lines: data.lines.map((line, index) => ({
      accountId: line.accountId,
      amountCents: money(line.amount, ['lines', index, 'amount']),
      customerId: line.customerId ?? null,
      pulseJobId: line.pulseJobId ?? null,
      memo: line.memo,
    })),
  };
}

const options = (data: z.output<typeof expenseSchema>) => ({
  submit: data.submit ? { approverId: data.approverId ?? null } : null,
});

export async function createExpenseAction(
  input: z.input<typeof expenseSchema>,
): Promise<ActionResult<SavedExpense>> {
  return runAction(expenseSchema, input, (data, ctx) => createExpense(ctx, toInput(data), options(data)), {
    permission: 'expense:submit',
  });
}

const updateSchema = expenseFields
  .extend({ id: z.uuid(), version: z.number().int().min(1) })
  .superRefine(receiptOrMiles);

export async function updateExpenseAction(
  input: z.input<typeof updateSchema>,
): Promise<ActionResult<SavedExpense>> {
  return runAction(
    updateSchema,
    input,
    (data, ctx) => updateExpense(ctx, data.id, toInput(data), data.version, options(data)),
    { permission: 'expense:submit' },
  );
}

export async function submitExpenseAction(input: {
  id: string;
  approverId: string | null;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), approverId: z.uuid().nullable() }),
    input,
    (data, ctx) => submitExpense(ctx, data.id, data.approverId),
    { permission: 'expense:submit' },
  );
}

export async function withdrawExpenseAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => withdrawExpense(ctx, data.id), {
    permission: 'expense:submit',
  });
}

export async function deleteExpenseAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => deleteExpenseDraft(ctx, data.id), {
    permission: 'expense:submit',
  });
}

export async function approveExpenseAction(input: {
  id: string;
}): Promise<ActionResult<{ entryNumber: string }>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => approveExpense(ctx, data.id), {
    permission: 'expense:approve',
  });
}

export async function rejectExpenseAction(input: { id: string; note: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), note: z.string().trim().min(1, 'Say what needs to change.').max(1000) }),
    input,
    (data, ctx) => rejectExpense(ctx, data.id, data.note),
    { permission: 'expense:approve' },
  );
}

export async function voidExpenseAction(input: { id: string; reason: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why it is void.').max(500) }),
    input,
    (data, ctx) => voidExpense(ctx, data.id, data.reason),
    { permission: 'bill:enter' },
  );
}

const payBackSchema = z.object({
  expenseIds: z.array(z.uuid()).min(1, 'Pick at least one expense to pay back.').max(500),
  paidOn: iso,
  accountId: z.uuid('Pick the account the money left from.'),
  method: z.enum(REIMBURSEMENT_METHODS),
  reference: text(100),
  memo: text(1000),
});

export async function payReimbursementsAction(
  input: z.input<typeof payBackSchema>,
): Promise<ActionResult<PayBackResult>> {
  return runAction(payBackSchema, input, (data, ctx) => payReimbursements(ctx, data), {
    permission: 'bill:pay',
  });
}

export async function voidReimbursementPaymentAction(input: {
  id: string;
  reason: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why it is void.').max(500) }),
    input,
    (data, ctx) => voidReimbursementPayment(ctx, data.id, data.reason),
    { permission: 'bill:pay' },
  );
}

export async function removeExpenseFileAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => removeExpenseFile(ctx, data.id), {
    permission: 'expense:submit',
  });
}
