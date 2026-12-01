'use server';
/**
 * Invoice, credit note, recurring and journal actions (docs/ledger/SPEC.md 4.5, 6). The domain
 * checks the Ledger right of each. A send queues its email in the posting transaction; the email
 * itself (PDF, attachment, Resend or the local outbox) goes out after the response with `after()`.
 */
import { after } from 'next/server';
import { z } from 'zod';
import { createInvoiceDraft, creditInvoiceLine, deleteInvoiceDraft, updateInvoiceDraft } from '@/server/domain/invoices';
import { applyCreditNote, editSentInvoice, newViewLink, resendInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { appOrigin, deliverInvoiceEmail } from '@/server/domain/invoice-email';
import { publicInvoicePath } from '@/server/domain/public-links';
import { runRecurringNow, saveRecurring, setRecurringActive, type RecurringRunResult } from '@/server/domain/recurring';
import { postManualEntry, reverseManualEntry } from '@/server/domain/journal';
import type { DomainContext } from '@/server/domain/_shared';
import { parseMoney } from '@/lib/money';
import { runAction, type ActionResult } from './_action';

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional().transform((value) => (value ? value : null));
const optionalId = z.uuid().nullable().optional().transform((value) => value ?? null);
const decimal = z.string().trim().regex(/^[+-]?(\d+(\.\d*)?|\.\d+)$/, 'Type a number.');

const lineSchema = z.object({
  itemId: optionalId,
  description: z.string().trim().max(1000),
  quantity: decimal,
  unitPrice: decimal,
  accountId: optionalId,
  taxRateId: optionalId,
  serviceDate: iso.nullable().optional().transform((value) => value ?? null),
});

const invoiceSchema = z.object({
  customerId: z.uuid('Pick a customer.'),
  issueDate: iso,
  termsId: optionalId,
  dueDate: iso.nullable().optional().transform((value) => value ?? null),
  poNumber: optionalText(100),
  memo: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z.array(lineSchema).max(500),
});

/** Sends the queued email after the response. A failure stays on the email row. */
function deliverLater(ctx: DomainContext, emailId: string | null, token: string | null): void {
  if (!emailId) return;
  after(async () => {
    try {
      await deliverInvoiceEmail(ctx, emailId, token);
    } catch (error) {
      console.error('[ledger] invoice email delivery failed', { orgId: ctx.orgId, emailId, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

const kindSchema = z.enum(['invoice', 'credit_note']);

export async function createInvoiceAction(input: z.input<typeof invoiceSchema> & { kind?: 'invoice' | 'credit_note' }): Promise<ActionResult<{ id: string }>> {
  return runAction(invoiceSchema.extend({ kind: kindSchema.default('invoice') }), input, async (data, ctx) => {
    const { kind, ...rest } = data;
    return { id: await createInvoiceDraft(ctx, kind, rest) };
  });
}

const updateSchema = invoiceSchema.extend({ id: z.uuid(), version: z.number().int().min(0) });

export async function updateInvoiceDraftAction(input: z.input<typeof updateSchema>): Promise<ActionResult<void>> {
  return runAction(updateSchema, input, (data, ctx) => {
    const { id, version, ...rest } = data;
    return updateInvoiceDraft(ctx, id, rest, version);
  });
}

const editSentSchema = updateSchema.extend({ resend: z.boolean().default(false) });

export async function editSentInvoiceAction(input: z.input<typeof editSentSchema>): Promise<ActionResult<{ emailed: boolean }>> {
  return runAction(editSentSchema, input, async (data, ctx) => {
    const { id, version, resend, ...rest } = data;
    const done = await editSentInvoice(ctx, id, rest, version, { resend });
    deliverLater(ctx, done.emailId, done.token);
    return { emailed: done.emailId !== null };
  });
}

export async function deleteInvoiceDraftAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => deleteInvoiceDraft(ctx, data.id));
}

const sendSchema = z.object({ id: z.uuid(), email: z.boolean(), version: z.number().int().min(0).nullable().optional() });

export async function sendInvoiceAction(input: z.input<typeof sendSchema>): Promise<ActionResult<{ number: string; emailed: boolean; link: string }>> {
  return runAction(sendSchema, input, async (data, ctx) => {
    const sent = await sendInvoice(ctx, data.id, { email: data.email, version: data.version ?? null });
    deliverLater(ctx, sent.emailId, sent.token);
    return { number: sent.number, emailed: sent.emailId !== null, link: `${appOrigin()}${publicInvoicePath(sent.token)}` };
  });
}

export async function resendInvoiceAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, async (data, ctx) => {
    const done = await resendInvoice(ctx, data.id);
    deliverLater(ctx, done.emailId, done.token);
  });
}

export async function copyLinkAction(input: { id: string }): Promise<ActionResult<{ link: string }>> {
  return runAction(z.object({ id: z.uuid() }), input, async (data, ctx) => ({ link: `${appOrigin()}${publicInvoicePath(await newViewLink(ctx, data.id))}` }), { revalidate: false });
}

export async function voidInvoiceAction(input: { id: string; reason: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid(), reason: z.string().trim().min(3, 'Say why it is void.').max(500) }), input, (data, ctx) => voidInvoice(ctx, data.id, data.reason));
}

export async function creditLineAction(input: { invoiceId: string; lineId: string }): Promise<ActionResult<{ id: string }>> {
  return runAction(z.object({ invoiceId: z.uuid(), lineId: z.uuid() }), input, async (data, ctx) => ({ id: await creditInvoiceLine(ctx, data.invoiceId, data.lineId) }));
}

export async function applyCreditNoteAction(input: { creditNoteId: string; invoiceId: string; amount: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ creditNoteId: z.uuid(), invoiceId: z.uuid(), amount: z.string().trim() }), input, (data, ctx) => {
    const cents = parseMoney(data.amount);
    if (cents === null || cents <= BigInt(0)) throw new z.ZodError([{ code: 'custom', path: ['amount'], message: 'Type an amount above zero.', input: data.amount }]);
    return applyCreditNote(ctx, data.creditNoteId, data.invoiceId, cents);
  });
}

const recurringSchema = z.object({
  id: z.uuid().nullable(),
  version: z.number().int().min(0).nullable(),
  customerId: z.uuid('Pick a customer.'),
  name: z.string().trim().min(1, 'Give it a name.').max(200),
  cadence: z.enum(['weekly', 'monthly', 'quarterly']),
  weekday: z.number().int().min(0).max(6).nullable(),
  dayOfMonth: z.number().int().min(1).max(28).nullable(),
  lastDay: z.boolean(),
  monthOfQuarter: z.number().int().min(1).max(3).nullable(),
  startDate: iso,
  endDate: iso.nullable(),
  termsId: optionalId,
  memo: optionalText(2000),
  lines: z.array(lineSchema).min(1, 'Add a line.').max(200),
});

export async function saveRecurringAction(input: z.input<typeof recurringSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(recurringSchema, input, async (data, ctx) => {
    const { id, version, ...rest } = data;
    return { id: await saveRecurring(ctx, id, rest, version) };
  });
}

export async function setRecurringActiveAction(input: { id: string; active: boolean }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid(), active: z.boolean() }), input, (data, ctx) => setRecurringActive(ctx, data.id, data.active));
}

export async function runRecurringNowAction(): Promise<ActionResult<RecurringRunResult>> {
  return runAction(z.object({}), {}, (_data, ctx) => runRecurringNow(ctx));
}

const manualSchema = z.object({
  date: iso,
  memo: z.string().trim().min(1, 'Say what the entry is for.').max(500),
  lines: z
    .array(z.object({ accountId: z.uuid('Pick an account.'), debit: z.string().trim(), credit: z.string().trim(), memo: optionalText(500) }))
    .min(2, 'An entry needs two or more lines.')
    .max(100),
});

export async function postManualEntryAction(input: z.input<typeof manualSchema>): Promise<ActionResult<{ number: string }>> {
  return runAction(manualSchema, input, async (data, ctx) => {
    const lines = data.lines.map((line, index) => {
      const debit = line.debit === '' ? BigInt(0) : parseMoney(line.debit);
      const credit = line.credit === '' ? BigInt(0) : parseMoney(line.credit);
      if (debit === null || credit === null || debit < BigInt(0) || credit < BigInt(0)) {
        throw new z.ZodError([{ code: 'custom', path: ['lines', index, 'debit'], message: 'Type an amount, like 125.00.', input: line.debit }]);
      }
      return { accountId: line.accountId, debitCents: debit, creditCents: credit, memo: line.memo };
    });
    return { number: await postManualEntry(ctx, { date: data.date, memo: data.memo, lines }) };
  });
}

export async function reverseEntryAction(input: { id: string; date: string }): Promise<ActionResult<{ number: string }>> {
  return runAction(z.object({ id: z.uuid(), date: iso }), input, async (data, ctx) => ({ number: await reverseManualEntry(ctx, data.id, data.date) }));
}
