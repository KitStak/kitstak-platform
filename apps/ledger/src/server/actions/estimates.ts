'use server';
import { collectPricing } from '@/server/domain/quote-delivery';
/**
 * Estimate actions. The domain checks the Ledger right of each. A send queues its email in the send
 * transaction; the email itself (PDF, Resend or the local outbox) goes out after the response.
 */
import { after } from 'next/server';
import { z } from 'zod';
import {
  createEstimate,
  decideEstimate,
  deleteEstimate,
  sendEstimate,
  turnEstimateIntoInvoice,
  updateEstimate,
} from '@/server/domain/estimates';
import { deliverEstimateEmail } from '@/server/domain/estimate-mail';
import { orgToday } from '@/server/domain/invoices';
import type { DomainContext } from '@/server/domain/_shared';
import { invoiceSchema, iso, lineSchema, optionalText } from '@/server/operations/invoices';
import { runAction, type ActionResult } from './_action';

const estimateSchema = z.object({
  customerId: z.uuid('Pick a customer.'),
  issueDate: iso,
  expiresOn: iso
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  poNumber: optionalText(100),
  memo: optionalText(2000),
  internalNote: optionalText(2000),
  lines: z.array(lineSchema).max(500),
  discount: invoiceSchema.shape.discount,
});

function deliverLater(ctx: DomainContext, emailId: string | null, token: string | null): void {
  if (!emailId) return;
  after(async () => {
    try {
      await deliverEstimateEmail(ctx, emailId, token);
    } catch (error) {
      console.error('[ledger] estimate email delivery failed', {
        orgId: ctx.orgId,
        emailId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export async function createEstimateAction(
  input: z.input<typeof estimateSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(estimateSchema, input, async (data, ctx) => ({ id: await createEstimate(ctx, data) }), {
    permission: 'invoice:write',
  });
}

const updateSchema = estimateSchema.extend({ id: z.uuid(), version: z.number().int().min(0) });

export async function updateEstimateAction(input: z.input<typeof updateSchema>): Promise<ActionResult<void>> {
  return runAction(
    updateSchema,
    input,
    (data, ctx) => {
      const { id, version, ...rest } = data;
      return updateEstimate(ctx, id, rest, version);
    },
    { permission: 'invoice:write' },
  );
}

export async function deleteEstimateAction(input: { id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => deleteEstimate(ctx, data.id), {
    permission: 'invoice:write',
  });
}

const sendSchema = z.object({ id: z.uuid(), email: z.boolean(), message: optionalText(4000) });

export async function sendEstimateAction(
  input: z.input<typeof sendSchema>,
): Promise<ActionResult<{ number: string; emailed: boolean }>> {
  return runAction(
    sendSchema,
    input,
    async (data, ctx) => {
      const sent = await sendEstimate(ctx, data.id, { email: data.email, message: data.message });
      deliverLater(ctx, sent.emailId, sent.token);
      return { number: sent.number, emailed: sent.emailId !== null };
    },
    { permission: 'invoice:write' },
  );
}

const decideSchema = z.object({
  id: z.uuid(),
  decision: z.enum(['accepted', 'declined']),
  note: optionalText(2000),
});

export async function decideEstimateAction(input: z.input<typeof decideSchema>): Promise<ActionResult<void>> {
  return runAction(
    decideSchema,
    input,
    (data, ctx) => decideEstimate(ctx, data.id, data.decision, data.note),
    { permission: 'invoice:write' },
  );
}

export async function turnEstimateIntoInvoiceAction(input: {
  id: string;
}): Promise<ActionResult<{ invoiceId: string }>> {
  return runAction(
    z.object({ id: z.uuid() }),
    input,
    async (data, ctx) => ({
      invoiceId: await turnEstimateIntoInvoice(ctx, data.id, await orgToday(ctx)),
    }),
    { permission: 'invoice:write' },
  );
}

export async function collectPricingAction(input: { id: string }) {
  return runAction(
    z.object({ id: z.uuid() }),
    input,
    async (data, ctx) => ({
      outcome: await collectPricing(ctx, data.id),
    }),
    { permission: ['money:read', 'invoice:write'] },
  );
}
