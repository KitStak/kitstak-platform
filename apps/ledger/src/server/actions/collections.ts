'use server';
/**
 * Collections actions (docs/ledger/SPEC.md 4.6, 6): payments and their applications, refunds,
 * deposits, write offs, disputes, promises, call notes, reminders and statements. The domain
 * checks the Ledger right of each. Amounts arrive as typed text ("1,234.50") and are parsed here.
 */
import { after } from 'next/server';
import { z } from 'zod';
import {
  recordPayment,
  applyPaymentCredit,
  removeApplication,
  refundCredit,
  voidPayment,
} from '@/server/domain/payments';
import { makeDeposit, voidDeposit } from '@/server/domain/deposits';
import {
  addCollectionNote,
  cancelPromise,
  decideWriteOff,
  makePromise,
  openDispute,
  resolveDispute,
  reverseWriteOff,
  setInvoiceReminders,
  writeOffInvoice,
} from '@/server/domain/collections';
import {
  deliverReminder,
  previewInvoiceReminder,
  saveReminderSetup,
  sendReminderNow,
  type InvoiceReminderPreview,
} from '@/server/domain/reminders';
import { emailStatement } from '@/server/domain/statements';
import { openInvoicesFor, type OpenInvoiceOption } from '@/server/domain/payment-reads';
import { markNotificationsRead } from '@/server/domain/notifications';
import type { DomainContext } from '@/server/domain/_shared';
import { PAYMENT_METHODS } from '@/lib/ledger-enums';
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

/** A typed amount in cents, or a field error. `optional`: empty is null. */
function money(value: string, path: (string | number)[], optional = false): Cents | null {
  if (optional && value.trim() === '') return null;
  const cents = parseMoney(value);
  if (cents === null || cents < BigInt(0))
    throw new z.ZodError([{ code: 'custom', path, message: 'Type an amount, like 125.00.', input: value }]);
  return cents;
}

const applications = z.array(z.object({ invoiceId: z.uuid(), amount: z.string().trim() })).max(200);
const parseApplications = (rows: z.output<typeof applications>) =>
  rows
    .map((row, index) => ({
      invoiceId: row.invoiceId,
      amountCents: money(row.amount || '0', ['applications', index, 'amount'])!,
    }))
    .filter((row) => row.amountCents > BigInt(0));

const paymentSchema = z.object({
  customerId: z.uuid('Pick a customer.'),
  receivedOn: iso,
  method: z.enum(PAYMENT_METHODS),
  reference: text(100),
  amount: z.string().trim().min(1, 'Type the amount received.'),
  depositToAccountId: z.uuid().nullable(),
  memo: text(1000),
  applications,
});

export async function recordPaymentAction(
  input: z.input<typeof paymentSchema>,
): Promise<ActionResult<{ id: string; number: string }>> {
  return runAction(
    paymentSchema,
    input,
    (data, ctx) =>
      recordPayment(ctx, {
        ...data,
        amountCents: money(data.amount, ['amount'])!,
        applications: parseApplications(data.applications),
      }),
    { permission: 'payment:record' },
  );
}

export async function applyPaymentCreditAction(input: {
  paymentId: string;
  appliedOn: string;
  applications: { invoiceId: string; amount: string }[];
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ paymentId: z.uuid(), appliedOn: iso, applications }),
    input,
    (data, ctx) =>
      applyPaymentCredit(ctx, data.paymentId, parseApplications(data.applications), data.appliedOn),
    { permission: 'payment:record' },
  );
}

export async function removeApplicationAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => removeApplication(ctx, data.id), {
    permission: ['payment:record', 'invoice:write'],
  });
}

const voidSchema = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(3, 'Say why it is void, for example "Check bounced".').max(500),
});

export async function voidPaymentAction(input: z.input<typeof voidSchema>): Promise<ActionResult<void>> {
  return runAction(voidSchema, input, (data, ctx) => voidPayment(ctx, data.id, data.reason), {
    permission: 'payment:record',
  });
}

export async function voidDepositAction(
  input: z.input<typeof voidSchema>,
): Promise<ActionResult<{ payments: number }>> {
  return runAction(voidSchema, input, (data, ctx) => voidDeposit(ctx, data.id, data.reason), {
    permission: 'payment:record',
  });
}

const refundSchema = z.object({
  fromKind: z.enum(['payment', 'credit_note']),
  fromId: z.uuid(),
  amount: z.string().trim(),
  refundedOn: iso,
  bankAccountId: z.uuid('Pick the bank account the money left from.'),
  method: z.enum(PAYMENT_METHODS),
  reference: text(100),
  memo: text(1000),
});

export async function refundCreditAction(
  input: z.input<typeof refundSchema>,
): Promise<ActionResult<{ id: string; number: string }>> {
  return runAction(
    refundSchema,
    input,
    (data, ctx) =>
      refundCredit(ctx, {
        from: { kind: data.fromKind, id: data.fromId },
        amountCents: money(data.amount, ['amount'])!,
        refundedOn: data.refundedOn,
        bankAccountId: data.bankAccountId,
        method: data.method,
        reference: data.reference,
        memo: data.memo,
      }),
    { permission: 'payment:record' },
  );
}

const depositSchema = z.object({
  paymentIds: z.array(z.uuid()).min(1, 'Pick at least one payment.').max(500),
  depositedOn: iso,
  bankAccountId: z.uuid('Pick the bank account.'),
  fee: z.string().trim().default(''),
  feeAccountId: z.uuid().nullable(),
  memo: text(500),
});

export async function makeDepositAction(
  input: z.input<typeof depositSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(
    depositSchema,
    input,
    async (data, ctx) => ({
      id: await makeDeposit(ctx, {
        paymentIds: data.paymentIds,
        depositedOn: data.depositedOn,
        bankAccountId: data.bankAccountId,
        feeCents: money(data.fee, ['fee'], true) ?? BigInt(0),
        feeAccountId: data.feeAccountId,
        memo: data.memo,
      }),
    }),
    { permission: 'payment:record' },
  );
}

const writeOffSchema = z.object({
  invoiceId: z.uuid(),
  amount: z.string().trim(),
  date: iso,
  accountId: z.uuid().nullable(),
  reason: z.string().trim().min(3, 'Say why it is written off.').max(500),
});

export async function writeOffAction(
  input: z.input<typeof writeOffSchema>,
): Promise<ActionResult<{ waiting: boolean }>> {
  return runAction(
    writeOffSchema,
    input,
    async (data, ctx) => {
      const done = await writeOffInvoice(ctx, {
        invoiceId: data.invoiceId,
        amountCents: money(data.amount, ['amount'])!,
        date: data.date,
        accountId: data.accountId,
        reason: data.reason,
      });
      return { waiting: done.waiting };
    },
    { permission: 'collections:manage' },
  );
}

export async function decideWriteOffAction(input: {
  id: string;
  approve: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ id: z.uuid(), approve: z.boolean() }),
    input,
    (data, ctx) => decideWriteOff(ctx, data.id, data.approve),
    { permission: 'writeoff:approve' },
  );
}

export async function reverseWriteOffAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => reverseWriteOff(ctx, data.id), {
    permission: 'writeoff:approve',
  });
}

const disputeSchema = z.object({
  invoiceLineId: z.uuid('Pick the line in dispute.'),
  amount: z.string().trim().default(''),
  reason: z.string().trim().min(3, 'Say what the customer disputes.').max(1000),
});

export async function openDisputeAction(
  input: z.input<typeof disputeSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(
    disputeSchema,
    input,
    async (data, ctx) => ({
      id: await openDispute(ctx, {
        invoiceLineId: data.invoiceLineId,
        amountCents: money(data.amount, ['amount'], true),
        reason: data.reason,
      }),
    }),
    { permission: 'collections:manage' },
  );
}

const resolveSchema = z.object({
  id: z.uuid(),
  outcome: z.enum(['credit', 'drop']),
  amount: z.string().trim().default(''),
});

export async function resolveDisputeAction(
  input: z.input<typeof resolveSchema>,
): Promise<ActionResult<{ creditNoteNumber: string | null }>> {
  return runAction(
    resolveSchema,
    input,
    async (data, ctx) => {
      const done = await resolveDispute(
        ctx,
        data.id,
        data.outcome === 'drop'
          ? { kind: 'drop' }
          : { kind: 'credit', amountCents: money(data.amount, ['amount'])! },
      );
      return { creditNoteNumber: done.creditNoteNumber };
    },
    { permission: 'collections:manage' },
  );
}

const promiseSchema = z.object({
  customerId: z.uuid(),
  invoiceIds: z.array(z.uuid()).min(1, 'Pick at least one invoice.').max(200),
  promisedDate: iso,
  amount: z.string().trim().default(''),
  note: text(1000),
});

export async function makePromiseAction(
  input: z.input<typeof promiseSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(
    promiseSchema,
    input,
    async (data, ctx) => ({
      id: await makePromise(ctx, {
        customerId: data.customerId,
        invoiceIds: data.invoiceIds,
        promisedDate: data.promisedDate,
        amountCents: money(data.amount, ['amount'], true),
        note: data.note,
      }),
    }),
    { permission: 'collections:manage' },
  );
}

export async function cancelPromiseAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => cancelPromise(ctx, data.id), {
    permission: 'collections:manage',
  });
}

export async function addCollectionNoteAction(input: {
  customerId: string;
  note: string;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ customerId: z.uuid(), note: z.string().trim().min(2, 'Write the note.').max(2000) }),
    input,
    (data, ctx) => addCollectionNote(ctx, data.customerId, data.note),
    { permission: 'collections:manage' },
  );
}

export async function setInvoiceRemindersAction(input: {
  invoiceId: string;
  on: boolean;
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({ invoiceId: z.uuid(), on: z.boolean() }),
    input,
    (data, ctx) => setInvoiceReminders(ctx, data.invoiceId, data.on),
    { permission: 'collections:manage' },
  );
}

function deliverLater(ctx: DomainContext, emailId: string): void {
  after(async () => {
    try {
      await deliverReminder(ctx, emailId);
    } catch (error) {
      console.error('[ledger] reminder delivery failed', {
        orgId: ctx.orgId,
        emailId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export async function sendReminderNowAction(input: {
  customerId: string;
}): Promise<ActionResult<{ invoices: number }>> {
  return runAction(
    z.object({ customerId: z.uuid() }),
    input,
    async (data, ctx) => {
      const done = await sendReminderNow(ctx, data.customerId);
      deliverLater(ctx, done.emailId);
      return { invoices: done.invoices };
    },
    { permission: 'collections:manage' },
  );
}

/** Read only: what the next reminder for one invoice would say today. Nothing changes, so nothing is revalidated. */
export async function previewReminderAction(input: {
  invoiceId: string;
}): Promise<ActionResult<InvoiceReminderPreview>> {
  return runAction(
    z.object({ invoiceId: z.uuid() }),
    input,
    async (data, ctx) => previewInvoiceReminder(ctx, data.invoiceId),
    { permission: 'money:read', revalidate: false },
  );
}

export async function emailStatementAction(input: {
  customerId: string;
  asOf?: string | null;
}): Promise<ActionResult<{ status: 'sent' | 'queued' | 'failed'; to: readonly string[] }>> {
  return runAction(
    z.object({ customerId: z.uuid(), asOf: iso.nullable().optional() }),
    input,
    async (data, ctx) => {
      const done = await emailStatement(ctx, data.customerId, data.asOf ?? null);
      return { status: done.status, to: done.to };
    },
    { permission: 'collections:manage' },
  );
}

const reminderRuleSchema = z.object({
  offsetDays: z.number().int().min(-60).max(365),
  repeatEveryDays: z.number().int().min(1).max(365).nullable(),
  maxCount: z.number().int().min(1).max(20).nullable(),
  subject: z.string().trim().min(1, 'Needs a subject.').max(300),
  body: z.string().trim().min(1, 'Needs wording.').max(4000),
  active: z.boolean(),
});

export async function saveReminderSetupAction(input: {
  enabled: boolean;
  graceDays: number;
  rules: z.input<typeof reminderRuleSchema>[];
}): Promise<ActionResult<void>> {
  return runAction(
    z.object({
      enabled: z.boolean(),
      graceDays: z.number().int().min(0).max(60),
      rules: z.array(reminderRuleSchema).max(10),
    }),
    input,
    (data, ctx) => saveReminderSetup(ctx, data),
    { permission: 'settings:manage' },
  );
}

/** The open invoices of a customer, for the apply grid when the person picks a customer. */
export async function openInvoicesAction(input: {
  customerId: string;
}): Promise<ActionResult<readonly OpenInvoiceOption[]>> {
  return runAction(
    z.object({ customerId: z.uuid() }),
    input,
    (data, ctx) => openInvoicesFor(ctx, data.customerId),
    { permission: 'money:read', revalidate: false },
  );
}

export async function markNotificationsReadAction(): Promise<ActionResult<void>> {
  return runAction(z.object({}), {}, (_data, ctx) => markNotificationsRead(ctx), { permission: 'role' });
}
