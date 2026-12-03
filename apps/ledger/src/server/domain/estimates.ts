/**
 * Estimates, or quotes (docs/ledger/SPEC.md 4.5, polish round 2). An estimate uses the invoice
 * editor and the invoice line rules, but it posts nothing: it is a price the customer can say yes
 * or no to. It takes its EST number when it is first sent, and goes to the customer with its PDF
 * and a no login link where they accept or decline. "Turn into invoice" copies its lines to a
 * draft invoice and links the two both ways (`estimates.invoice_id`). Every write is one
 * transaction with its activity row.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { estimateLines, estimates } from '@/server/db/schema';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import { DISCOUNT_REF_PREFIX, discountFromRef, type DiscountInput } from '@/lib/calc/discount';
import type { EstimateStatus } from '@/lib/calc/estimate-status';
import { requireRight } from './access';
import { logActivity } from './activity';
import { insertDraft, prepareDocument, type InvoiceLineInput, type PreparedLine } from './invoice-core';
import { textArray } from './invoice-email';
import { estimateEmailTextTemplate, estimateSubject } from '@/server/mail/estimate-email';
import { readEstimateDocument } from './estimate-document';
import { issueEstimateLink } from './estimate-links';
import { nextNumber } from './numbering';
import { asDomainError } from './posting';
import { actorUserId, isUuid, type DomainContext } from './_shared';

export interface EstimateInput {
  readonly customerId: string;
  readonly issueDate: string;
  /** The last day the price holds. Null: no end. */
  readonly expiresOn: string | null;
  readonly poNumber: string | null;
  readonly memo: string | null;
  readonly internalNote: string | null;
  readonly lines: readonly InvoiceLineInput[];
  /** A discount under the subtotal, before tax, like an invoice's (4.5.4). Turn into invoice keeps it. */
  readonly discount?: DiscountInput | null;
}

type Head = {
  id: string;
  number: string | null;
  status: EstimateStatus;
  version: number;
  customer_id: string;
  send_count: number;
  invoice_id: string | null;
  expires_on: string | null;
};

async function lockEstimate(tx: Transaction, ctx: DomainContext, id: string): Promise<Head> {
  if (!isUuid(id)) throw notFound('That estimate');
  const found = await tx.execute<Head>(
    sql`select id, number, status, version, customer_id, send_count, invoice_id, expires_on::text from ledger.estimates
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid and deleted_at is null for update`,
  );
  const row = found.rows[0];
  if (!row) throw notFound('That estimate');
  return row;
}

/** The invoice rules for the lines, the discount and the totals; an estimate has no terms and no due date. */
async function prepare(tx: Transaction, ctx: DomainContext, input: EstimateInput) {
  if (input.expiresOn !== null && !isIsoDate(input.expiresOn))
    throw invalid('The good until date is not a date.', { expiresOn: 'Not a date.' });
  if (input.expiresOn !== null && isIsoDate(input.issueDate) && input.expiresOn < input.issueDate)
    throw invalid('The good until date is on or after the estimate date.', {
      expiresOn: 'On or after the estimate date.',
    });
  if (input.lines.length === 0) throw invalid('Add at least one line.', { lines: 'Add a line.' });
  return prepareDocument(tx, ctx, {
    customerId: input.customerId,
    issueDate: input.issueDate,
    termsId: null,
    dueDate: null,
    poNumber: input.poNumber,
    memo: input.memo,
    internalNote: input.internalNote,
    lines: input.lines,
    discount: input.discount ?? null,
  });
}

/** Only a discount line keeps its marker on an estimate line (the CHECK of 0015). */
const discountRefOf = (ref: string | null): string | null =>
  ref?.startsWith(DISCOUNT_REF_PREFIX) ? ref.slice(0, 80) : null;

async function writeEstimateLines(
  tx: Transaction,
  ctx: DomainContext,
  estimateId: string,
  lines: readonly PreparedLine[],
): Promise<void> {
  await tx.execute(
    sql`delete from ledger.estimate_lines where org_id = ${ctx.orgId}::uuid and estimate_id = ${estimateId}::uuid`,
  );
  if (lines.length === 0) return;
  await tx.insert(estimateLines).values(
    lines.map((line) => ({
      orgId: ctx.orgId,
      estimateId,
      position: line.position,
      itemId: line.itemId,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      amountCents: line.amountCents,
      accountId: line.accountId,
      taxRateId: line.taxRateId,
      rateMillionths: line.rateMillionths,
      taxCents: line.taxCents,
      sourceRef: discountRefOf(line.sourceRef),
    })),
  );
}

const snapshot = (input: EstimateInput) => ({
  customerId: input.customerId,
  issueDate: input.issueDate,
  expiresOn: input.expiresOn,
  lines: input.lines.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    taxRateId: line.taxRateId,
  })),
  discount: input.discount ?? null,
});

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw asDomainError(error);
  }
}

/**
 * An estimate goes to a customer only when it says what the work is and what it costs: at least one
 * line with words or an item, and a total above $0.00.
 */
async function assertWorthSending(tx: Transaction, ctx: DomainContext, id: string): Promise<void> {
  const found = await tx.execute<{ named: number; total: string }>(
    sql`select (select count(*)::int from ledger.estimate_lines l where l.org_id = e.org_id and l.estimate_id = e.id and l.source_ref is null
                   and (l.item_id is not null or btrim(l.description) <> '')) as named,
               e.total_cents::text as total
          from ledger.estimates e where e.org_id = ${ctx.orgId}::uuid and e.id = ${id}::uuid`,
  );
  const row = found.rows[0];
  if (!row || row.named === 0)
    throw invalid('Say what the work is first: add a line with an item or a description.', {
      lines: 'Add a line.',
    });
  if (BigInt(row.total) <= BigInt(0))
    throw invalid('This estimate comes to $0.00. Add a price before you send it.', { lines: 'Add a price.' });
}

/** Makes a draft estimate. */
export const createEstimate = scoped(async function createEstimate(
  ctx: DomainContext,
  input: EstimateInput,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  return guarded(() =>
    db.transaction(async (tx) => {
      const doc = await prepare(tx, ctx, input);
      const by = actorUserId(ctx);
      const [row] = await tx
        .insert(estimates)
        .values({
          orgId: ctx.orgId,
          customerId: doc.customerId,
          issueDate: doc.issueDate,
          expiresOn: input.expiresOn,
          poNumber: doc.poNumber,
          memo: doc.memo,
          internalNote: doc.internalNote,
          currency: doc.currency,
          subtotalCents: doc.subtotalCents,
          taxCents: doc.taxCents,
          totalCents: doc.totalCents,
          createdBy: by,
          updatedBy: by,
        })
        .returning({ id: estimates.id });
      await writeEstimateLines(tx, ctx, row!.id, doc.lines);
      await logActivity(tx, ctx, {
        verb: 'estimate.created',
        entityType: 'estimate',
        entityId: row!.id,
        after: snapshot(input),
      });
      return row!.id;
    }),
  );
});

/** Saves a draft or sent estimate. `version` is the version the person saw. A sent estimate stays sent. */
export const updateEstimate = scoped(async function updateEstimate(
  ctx: DomainContext,
  id: string,
  input: EstimateInput,
  version: number,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  return guarded(() =>
    db.transaction(async (tx) => {
      const head = await lockEstimate(tx, ctx, id);
      if (head.status !== 'draft' && head.status !== 'sent')
        throw conflict(
          head.status === 'invoiced'
            ? 'This estimate is already an invoice. Change the invoice instead.'
            : 'The customer already answered this estimate, so it stays as it was.',
        );
      if (head.version !== version)
        throw conflict('Someone else changed this estimate. Open it again to see their changes.');
      const doc = await prepare(tx, ctx, input);
      await tx.execute(
        sql`update ledger.estimates set customer_id = ${doc.customerId}::uuid, issue_date = ${doc.issueDate}::date, expires_on = ${input.expiresOn}::date, po_number = ${doc.poNumber},
                   memo = ${doc.memo}, internal_note = ${doc.internalNote}, subtotal_cents = ${doc.subtotalCents}, tax_cents = ${doc.taxCents}, total_cents = ${doc.totalCents},
                   version = version + 1, updated_by = ${actorUserId(ctx)}::uuid, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await writeEstimateLines(tx, ctx, id, doc.lines);
      await logActivity(tx, ctx, {
        verb: 'estimate.edited',
        entityType: 'estimate',
        entityId: id,
        after: snapshot(input),
      });
    }),
  );
});

/** Deletes a draft estimate (softly; a draft has no number). */
export const deleteEstimate = scoped(async function deleteEstimate(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  await db.transaction(async (tx) => {
    const head = await lockEstimate(tx, ctx, id);
    if (head.status !== 'draft')
      throw conflict(
        'Only a draft can be deleted. A sent estimate keeps its number; mark it declined instead.',
      );
    await tx.execute(
      sql`update ledger.estimates set deleted_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, { verb: 'estimate.deleted', entityType: 'estimate', entityId: id });
  });
});

export interface EstimateSendResult {
  readonly number: string;
  /** The queued email and its view link token, for delivery after commit. Null when it was not emailed. */
  readonly emailId: string | null;
  readonly token: string | null;
}

/**
 * Sends an estimate: it takes its EST number the first time, and goes to the customer's invoice
 * emails with the PDF and a link to accept or decline. `email: false` marks it sent without email
 * (it went by hand or by phone).
 */
export const sendEstimate = scoped(async function sendEstimate(
  ctx: DomainContext,
  id: string,
  options: { readonly email: boolean; readonly message?: string | null },
): Promise<EstimateSendResult> {
  await requireRight(ctx, 'invoice:write');
  return guarded(() =>
    db.transaction(async (tx) => {
      const head = await lockEstimate(tx, ctx, id);
      if (head.status !== 'draft' && head.status !== 'sent')
        throw conflict(
          head.status === 'invoiced'
            ? 'This estimate is already an invoice.'
            : 'The customer already answered this estimate.',
        );
      await assertWorthSending(tx, ctx, id);
      const number = head.number ?? (await nextNumber(tx, ctx, 'estimate'));
      const sendNo = head.send_count + 1;
      await tx.execute(
        sql`update ledger.estimates set number = ${number}, status = 'sent', sent_at = now(), sent_by = ${actorUserId(ctx)}::uuid, send_count = ${sendNo},
                   version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      let emailId: string | null = null;
      let token: string | null = null;
      if (options.email) {
        const doc = await readEstimateDocument(ctx, id, tx);
        if (doc.customer.billingEmails.length === 0)
          throw invalid(
            `${doc.customer.name} has no invoice email yet. Add one on the customer, or mark it sent without email.`,
          );
        const message = options.message?.trim().slice(0, 4000) || null;
        const facts = {
          number,
          shopName: doc.shop.name,
          customerName: doc.customer.billingContactName || doc.customer.name,
          totalCents: doc.totalCents,
          expiresOn: doc.expiresOn,
          currency: doc.currency,
          message,
        };
        const result = await tx.execute<{ id: string }>(
          sql`insert into ledger.emails (org_id, kind, "to", subject, entity_type, entity_id, dedupe_key, status, body_text, message)
              values (${ctx.orgId}::uuid, 'estimate', ${textArray(doc.customer.billingEmails)}, ${estimateSubject(facts)}, 'estimate', ${id}::uuid,
                      ${`estimate:${id}:send:${sendNo}`}, 'queued', ${estimateEmailTextTemplate(facts)}, ${message})
              on conflict (org_id, dedupe_key) do update set updated_at = now()
              returning id`,
        );
        emailId = result.rows[0]!.id;
        token = await issueEstimateLink(tx, ctx, id);
      }
      await logActivity(tx, ctx, {
        verb: head.status === 'draft' ? 'estimate.sent' : 'estimate.resent',
        entityType: 'estimate',
        entityId: id,
        after: { number, emailed: options.email },
      });
      return { number, emailId, token };
    }),
  );
});

/** The customer said yes or no another way (phone, in person). */
export const decideEstimate = scoped(async function decideEstimate(
  ctx: DomainContext,
  id: string,
  decision: 'accepted' | 'declined',
  note: string | null,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  await db.transaction(async (tx) => {
    const head = await lockEstimate(tx, ctx, id);
    if (head.status !== 'sent' && head.status !== (decision === 'accepted' ? 'declined' : 'accepted')) {
      throw conflict(
        head.status === 'draft'
          ? 'Send it first, or mark it sent without email.'
          : head.status === 'invoiced'
            ? 'This estimate is already an invoice.'
            : `It is already ${head.status}.`,
      );
    }
    await tx.execute(
      sql`update ledger.estimates set status = ${decision}, decided_at = now(), decided_by = ${actorUserId(ctx)}::uuid, decided_name = ${ctx.userName}, decided_note = ${note?.trim().slice(0, 2000) || null},
                 version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: `estimate.${decision}`,
      entityType: 'estimate',
      entityId: id,
      after: { via: 'team', note },
    });
  });
});

/**
 * Turns the estimate into a draft invoice with the same customer, lines, PO number and note, and
 * links the two both ways. The invoice is a normal draft: check it and send it. A draft estimate
 * takes its number first, so the invoice can name it.
 */
export const turnEstimateIntoInvoice = scoped(async function turnEstimateIntoInvoice(
  ctx: DomainContext,
  id: string,
  issueDate: string,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  return guarded(() =>
    db.transaction(async (tx) => {
      const head = await lockEstimate(tx, ctx, id);
      if (head.status === 'invoiced' && head.invoice_id) return head.invoice_id;
      if (head.status === 'declined')
        throw conflict(
          'The customer turned this estimate down. Mark it accepted first if they changed their mind.',
        );
      const found = await tx.execute<{
        po_number: string | null;
        memo: string | null;
        internal_note: string | null;
      }>(
        sql`select po_number, memo, internal_note from ledger.estimates where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      const allLines = await tx.execute<{
        item_id: string | null;
        description: string;
        quantity: string;
        unit_price: string;
        account_id: string;
        tax_rate_id: string | null;
        source_ref: string | null;
      }>(
        sql`select item_id, description, quantity::text, unit_price::text, account_id, tax_rate_id, source_ref from ledger.estimate_lines
             where org_id = ${ctx.orgId}::uuid and estimate_id = ${id}::uuid order by position, created_at`,
      );
      const lineRows = { rows: allLines.rows.filter((line) => discountFromRef(line.source_ref) === null) };
      const discountRow = allLines.rows.find((line) => discountFromRef(line.source_ref) !== null);
      if (lineRows.rows.length === 0) throw invalid('This estimate has no lines to copy.');
      const number = head.number ?? (await nextNumber(tx, ctx, 'estimate'));
      const facts = found.rows[0]!;
      const doc = await prepareDocument(
        tx,
        ctx,
        {
          customerId: head.customer_id,
          issueDate,
          termsId: null,
          dueDate: null,
          poNumber: facts.po_number,
          memo: facts.memo,
          internalNote: [`From estimate ${number}.`, facts.internal_note].filter(Boolean).join(' '),
          lines: lineRows.rows.map((line) => ({
            itemId: line.item_id,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unit_price,
            accountId: line.account_id,
            taxRateId: line.tax_rate_id,
            serviceDate: null,
          })),
          discount: discountRow ? discountFromRef(discountRow.source_ref) : null,
        },
        lineRows.rows.map((line) => line.tax_rate_id).filter((rate): rate is string => rate !== null),
      );
      const invoiceId = await insertDraft(tx, ctx, 'invoice', doc, { source: 'manual' });
      // The estimate's files (a drawing, a site photo) go on the invoice too, ticked as they were.
      await tx.execute(
        sql`insert into ledger.attachments (org_id, entity_type, entity_id, name, content_type, size_bytes, storage, storage_key, data, uploaded_by, send_with_email)
            select org_id, 'invoice', ${invoiceId}::uuid, name, content_type, size_bytes, storage, storage_key, data, uploaded_by, send_with_email
              from ledger.attachments where org_id = ${ctx.orgId}::uuid and entity_type = 'estimate' and entity_id = ${id}::uuid order by created_at`,
      );
      await tx.execute(
        sql`update ledger.estimates set number = ${number}, status = 'invoiced', invoice_id = ${invoiceId}::uuid, invoiced_at = now(), version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'estimate.invoiced',
        entityType: 'estimate',
        entityId: id,
        after: { invoiceId },
      });
      await logActivity(tx, ctx, {
        verb: 'invoice.created',
        entityType: 'invoice',
        entityId: invoiceId,
        after: { fromEstimate: number },
      });
      return invoiceId!;
    }),
  );
});
