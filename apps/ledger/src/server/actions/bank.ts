'use server';
/**
 * Bank actions (docs/ledger/SPEC.md 4.9, 6): confirm a match, make a record from a line, not ours,
 * undo, the options behind "Pick another", rules, account details, adding an account, transfers and
 * reconciliations. Statement files go through `POST /api/v1/bank/statements` (no file rides on an
 * action). The domain checks the Ledger right of each, and that a person is behind every match.
 */
import { z } from 'zod';
import {
  confirmMatch,
  createFromLine,
  markNotOurs,
  undoLine,
  type MatchChoice,
} from '@/server/domain/bank-match';
import { lineOptions, type LineOptions } from '@/server/domain/bank-reads';
import {
  addBankAccount,
  deleteBankRule,
  saveBankAccountDetails,
  saveBankRule,
} from '@/server/domain/bank-settings';
import { reopenReconciliation, saveReconciliation } from '@/server/domain/reconciliations';
import { recordTransfer, voidTransfer } from '@/server/domain/transfers';
import { isDomainError } from '@/server/errors';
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

function money(value: string, path: string, options: { readonly allowNegative?: boolean } = {}): Cents {
  const cents = parseMoney(value);
  if (cents === null || (!options.allowNegative && cents < BigInt(0)))
    throw new z.ZodError([
      { code: 'custom', path: [path], message: 'Type an amount, like 1,234.50.', input: value },
    ]);
  return cents;
}

const RECORD_TYPES = [
  'payment',
  'deposit',
  'bill_payment',
  'expense',
  'reimbursement_payment',
  'refund',
  'transfer',
] as const;

const choiceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('records'),
    items: z
      .array(z.object({ type: z.enum(RECORD_TYPES), id: z.uuid() }))
      .min(1, 'Pick what this bank line is.')
      .max(50),
  }),
  z.object({
    kind: z.literal('payments'),
    paymentIds: z.array(z.uuid()).min(1, 'Pick the payments in this deposit.').max(50),
    fee: z.string().trim().max(24).optional(),
    feeAccountId: z.uuid().nullable().optional(),
  }),
  z.object({ kind: z.literal('transfer_pair'), otherLineId: z.uuid() }),
]);

function toChoice(data: z.output<typeof choiceSchema>): MatchChoice {
  if (data.kind === 'payments')
    return {
      kind: 'payments',
      paymentIds: data.paymentIds,
      feeCents: data.fee ? money(data.fee, 'fee') : BigInt(0),
      feeAccountId: data.feeAccountId ?? null,
    };
  return data;
}

export async function confirmMatchAction(input: {
  lineId: string;
  choice: z.input<typeof choiceSchema>;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ lineId: z.uuid(), choice: choiceSchema }),
    input,
    (data, ctx) => confirmMatch(ctx, data.lineId, toChoice(data.choice)),
    { permission: 'bank:reconcile' },
  );
}

/** Confirms several lines' suggestions a person reviewed and ticked, one line at a time. */
export async function confirmManyAction(input: {
  items: { lineId: string; choice: z.input<typeof choiceSchema> }[];
}): Promise<ActionResult<{ confirmed: number; failed: { lineId: string; message: string }[] }>> {
  return runAction(
    z.object({
      items: z
        .array(z.object({ lineId: z.uuid(), choice: choiceSchema }))
        .min(1, 'Tick the lines to confirm.')
        .max(200),
    }),
    input,
    async (data, ctx) => {
      let confirmed = 0;
      const failed: { lineId: string; message: string }[] = [];
      for (const item of data.items) {
        try {
          await confirmMatch(ctx, item.lineId, toChoice(item.choice));
          confirmed += 1;
        } catch (error) {
          failed.push({
            lineId: item.lineId,
            message: isDomainError(error) ? error.message : 'It could not be matched. Try it on its own.',
          });
        }
      }
      return { confirmed, failed };
    },
    { permission: 'bank:reconcile' },
  );
}

const createSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('customer_payment'),
    customerId: z.uuid('Pick the customer who paid.'),
    memo: text(500),
  }),
  z.object({
    kind: z.literal('vendor_payment'),
    vendorId: z.uuid('Pick the vendor you paid.'),
    memo: text(500),
  }),
  z.object({
    kind: z.literal('transfer'),
    otherAccountId: z.uuid('Pick the other account.'),
    memo: text(500),
  }),
  z.object({ kind: z.literal('other'), accountId: z.uuid('Pick what the money was for.'), memo: text(500) }),
]);

export async function createFromLineAction(input: {
  lineId: string;
  create: z.input<typeof createSchema>;
}): Promise<ActionResult<{ label: string }>> {
  return runAction(
    z.object({ lineId: z.uuid(), create: createSchema }),
    input,
    (data, ctx) => createFromLine(ctx, data.lineId, data.create),
    { permission: 'bank:reconcile' },
  );
}

export async function markNotOursAction(input: {
  lineId: string;
  note: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({
      lineId: z.uuid(),
      note: z.string().trim().min(1, 'Say why this line is not yours.').max(500),
    }),
    input,
    (data, ctx) => markNotOurs(ctx, data.lineId, data.note),
    { permission: 'bank:reconcile' },
  );
}

export async function undoLineAction(input: { lineId: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ lineId: z.uuid() }), input, (data, ctx) => undoLine(ctx, data.lineId), {
    permission: 'bank:reconcile',
  });
}

export async function lineOptionsAction(input: { lineId: string }): Promise<ActionResult<LineOptions>> {
  return runAction(z.object({ lineId: z.uuid() }), input, (data, ctx) => lineOptions(ctx, data.lineId), {
    permission: 'money:read',
    revalidate: false,
  });
}

const ruleSchema = z.object({
  id: z.uuid().nullable().optional(),
  bankAccountId: z.uuid().nullable(),
  contains: z.string().trim().min(3, 'Type at least 3 letters the bank writes.').max(120),
  accountId: z.uuid().nullable().optional(),
  vendorId: z.uuid().nullable().optional(),
  memo: text(500),
  active: z.boolean(),
});

export async function saveBankRuleAction(input: z.input<typeof ruleSchema>): Promise<ActionResult<string>> {
  return runAction(
    ruleSchema,
    input,
    (data, ctx) =>
      saveBankRule(ctx, data.id ?? null, {
        bankAccountId: data.bankAccountId,
        contains: data.contains,
        accountId: data.accountId ?? null,
        vendorId: data.vendorId ?? null,
        memo: data.memo,
        active: data.active,
      }),
    { permission: 'bank:reconcile' },
  );
}

export async function deleteBankRuleAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => deleteBankRule(ctx, data.id), {
    permission: 'bank:reconcile',
  });
}

const detailsSchema = z.object({
  id: z.uuid(),
  last4: text(4),
  openingBalance: z.string().trim().max(24),
  openingDate: iso.nullable(),
});

export async function saveBankAccountDetailsAction(
  input: z.input<typeof detailsSchema>,
): Promise<ActionResult<void>> {
  return runAction(
    detailsSchema,
    input,
    (data, ctx) =>
      saveBankAccountDetails(ctx, data.id, {
        last4: data.last4,
        openingBalanceCents: data.openingBalance
          ? money(data.openingBalance, 'openingBalance', { allowNegative: true })
          : BigInt(0),
        openingDate: data.openingDate,
      }),
    { permission: 'bank:reconcile' },
  );
}

export async function addBankAccountAction(input: {
  name: string;
  kind: 'bank' | 'card';
  last4: string | null;
}): Promise<ActionResult<string>> {
  return runAction(
    z.object({
      name: z.string().trim().min(1, 'Give the account a name.').max(120),
      kind: z.enum(['bank', 'card']),
      last4: text(4),
    }),
    input,
    (data, ctx) => addBankAccount(ctx, data),
    { permission: 'settings:manage' },
  );
}

const transferSchema = z.object({
  fromAccountId: z.uuid('Pick the account the money left.'),
  toAccountId: z.uuid('Pick the account the money went to.'),
  transferredOn: iso,
  amount: z.string().trim().min(1, 'Type the amount.').max(24),
  memo: text(500),
});

export async function recordTransferAction(
  input: z.input<typeof transferSchema>,
): Promise<ActionResult<{ id: string; entryNumber: string }>> {
  return runAction(
    transferSchema,
    input,
    (data, ctx) =>
      recordTransfer(ctx, {
        fromAccountId: data.fromAccountId,
        toAccountId: data.toAccountId,
        transferredOn: data.transferredOn,
        amountCents: money(data.amount, 'amount'),
        memo: data.memo,
      }),
    { permission: 'bank:reconcile' },
  );
}

export async function voidTransferAction(input: { id: string; reason: string }): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why it is void.').max(500) }),
    input,
    (data, ctx) => voidTransfer(ctx, data.id, data.reason),
    { permission: 'bank:reconcile' },
  );
}

const reconcileSchema = z.object({
  bankAccountId: z.uuid(),
  endDate: iso,
  endBalance: z.string().trim().min(1, 'Type the ending balance on the statement.').max(24),
  finish: z.boolean(),
});

export async function saveReconciliationAction(
  input: z.input<typeof reconcileSchema>,
): Promise<ActionResult<{ finished: boolean; differenceCents: string }>> {
  return runAction(
    reconcileSchema,
    input,
    async (data, ctx) => {
      const saved = await saveReconciliation(ctx, {
        bankAccountId: data.bankAccountId,
        endDate: data.endDate,
        endBalanceCents: money(data.endBalance, 'endBalance', { allowNegative: true }),
        finish: data.finish,
      });
      return { finished: saved.finished, differenceCents: saved.differenceCents.toString() };
    },
    { permission: 'bank:reconcile' },
  );
}

export async function reopenReconciliationAction(input: {
  id: string;
  reason: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), reason: z.string().trim().min(1, 'Say why you are reopening it.').max(500) }),
    input,
    (data, ctx) => reopenReconciliation(ctx, data.id, data.reason),
    { permission: 'period:close' },
  );
}
