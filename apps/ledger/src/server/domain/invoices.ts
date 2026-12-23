/**
 * Invoice and credit note drafts (docs/ledger/SPEC.md 4.5.1, 4.5.4, 4.5.6). A draft is being
 * written: it has no number, posts nothing and counts for nothing. Drafts save with their version
 * (a stale version gets "Someone else changed this"), and delete softly so the history stays.
 * "Credit a line" makes a draft credit note from one invoice line. Every write is one transaction
 * with its activity row. Sending and everything after it is in invoice-posting.ts.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import type { InvoiceKind } from '@/lib/ledger-enums';
import { todayInZone } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { asDomainError } from './posting';
import {
  insertDraft,
  keepSourceLines,
  kindWord,
  lockInvoice,
  prepareDocument,
  ratesInUse,
  writeHeader,
  writeLines,
  type InvoiceInput,
} from './invoice-core';
import type { DomainContext } from './_shared';

export type { InvoiceInput, InvoiceLineInput } from './invoice-core';

const snapshot = (input: InvoiceInput) => ({
  customerId: input.customerId,
  issueDate: input.issueDate,
  dueDate: input.dueDate,
  termsId: input.termsId,
  poNumber: input.poNumber,
  lines: input.lines.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    taxRateId: line.taxRateId,
  })),
});

/** Today in the workspace's time zone. */
export const orgToday = scoped(async function orgToday(ctx: DomainContext): Promise<string> {
  const result = await db.execute<{ timezone: string }>(
    sql`select timezone from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  return todayInZone(result.rows[0]?.timezone ?? 'UTC');
});

/** Makes a draft invoice or credit note. */
export const createInvoiceDraft = scoped(async function createInvoiceDraft(
  ctx: DomainContext,
  kind: InvoiceKind,
  input: InvoiceInput,
  creditForInvoiceId: string | null = null,
  keepRateIds: readonly string[] = [],
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  try {
    return await db.transaction((tx) =>
      createInvoiceDraftInTx(tx, ctx, kind, input, creditForInvoiceId, keepRateIds),
    );
  } catch (error) {
    throw asDomainError(error);
  }
});

/** The draft inside the caller's transaction (a QuickBooks invoice is brought in and sent in one). Rights are the caller's job. */
export const createInvoiceDraftInTx = scoped(async function createInvoiceDraftInTx(
  tx: Transaction,
  ctx: DomainContext,
  kind: InvoiceKind,
  input: InvoiceInput,
  creditForInvoiceId: string | null = null,
  keepRateIds: readonly string[] = [],
): Promise<string> {
  const doc = await prepareDocument(tx, ctx, input, keepRateIds);
  if (creditForInvoiceId) {
    const original = await lockInvoice(tx, ctx, creditForInvoiceId);
    if (original.kind !== 'invoice' || original.customerId !== doc.customerId)
      throw invalid('A credit note credits an invoice of the same customer.');
  }
  const id = await insertDraft(tx, ctx, kind, doc, { creditForInvoiceId });
  await logActivity(tx, ctx, {
    verb: `${kind}.created`,
    entityType: kind,
    entityId: id,
    after: snapshot(input),
  });
  return id!;
}, 1);

/** Saves a draft. `version` is the version the person saw. */
export const updateInvoiceDraft = scoped(async function updateInvoiceDraft(
  ctx: DomainContext,
  id: string,
  input: InvoiceInput,
  version: number,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  try {
    await db.transaction(async (tx) => {
      const head = await lockInvoice(tx, ctx, id);
      if (head.status !== 'draft')
        throw conflict(
          `This ${kindWord(head.kind)} is already sent. Change it with Edit, or make a credit note.`,
        );
      if (head.version !== version) throw conflict('Someone else changed this invoice. Here is the new one.');
      const kept = { ...input, lines: await keepSourceLines(tx, ctx, id, input.lines) };
      const doc = await prepareDocument(tx, ctx, kept, await ratesInUse(tx, ctx, id));
      await writeHeader(tx, ctx, id, doc, version);
      await writeLines(tx, ctx, id, doc.lines);
      await logActivity(tx, ctx, {
        verb: `${head.kind}.edited`,
        entityType: head.kind,
        entityId: id,
        after: snapshot(input),
        meta: { draft: true },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Deletes a draft (softly). Sent documents are never deleted, they are voided. */
export const deleteInvoiceDraft = scoped(async function deleteInvoiceDraft(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  await db.transaction(async (tx) => {
    const head = await lockInvoice(tx, ctx, id);
    if (head.status !== 'draft')
      throw conflict(`A sent ${kindWord(head.kind)} is never deleted. Void it instead.`);
    await tx.execute(
      sql`update ledger.invoices set deleted_at = now(), updated_at = now(), version = version + 1 where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await tx.execute(
      sql`update ledger.invoice_sources set active = false, updated_at = now() where org_id = ${ctx.orgId}::uuid and invoice_id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, { verb: `${head.kind}.deleted`, entityType: head.kind, entityId: id });
  });
});

/**
 * "Credit a line" (4.5.6): a draft credit note for the invoice's customer with that line's
 * quantity, price, account and tax rate, pointing back at the invoice.
 */
export const creditInvoiceLine = scoped(async function creditInvoiceLine(
  ctx: DomainContext,
  invoiceId: string,
  lineId: string,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  const found = await db.execute<{
    customer_id: string;
    status: string;
    kind: string;
    number: string | null;
    item_id: string | null;
    description: string;
    quantity: string;
    unit_price: string;
    account_id: string;
    tax_rate_id: string | null;
    amount: string;
  }>(
    sql`select i.customer_id, i.status, i.kind, i.number, l.item_id, l.description, l.quantity::text, l.unit_price::text, l.account_id, l.tax_rate_id, l.amount_cents::text as amount
          from ledger.invoice_lines l join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
         where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${invoiceId}::uuid and l.id = ${lineId}::uuid and i.deleted_at is null`,
  );
  const line = found.rows[0];
  if (!line) throw invalid('That line is not on this invoice.');
  if (line.kind !== 'invoice' || !['sent', 'partially_paid', 'paid'].includes(line.status))
    throw conflict('Only a sent invoice can be credited.');
  if (BigInt(line.amount) <= BigInt(0))
    throw conflict(
      'This line takes money off the invoice, so there is nothing to credit. To charge it again, make a new invoice.',
    );
  return createInvoiceDraft(
    ctx,
    'credit_note',
    {
      customerId: line.customer_id,
      issueDate: await orgToday(ctx),
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: `Credit for ${line.number ?? 'an invoice'}: ${line.description}`,
      internalNote: null,
      lines: [
        {
          itemId: line.item_id,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unit_price,
          accountId: line.account_id,
          taxRateId: line.tax_rate_id,
          serviceDate: null,
        },
      ],
    },
    invoiceId,
    // The line's own rate, even when it was archived since the invoice was sent.
    line.tax_rate_id ? [line.tax_rate_id] : [],
  );
});
