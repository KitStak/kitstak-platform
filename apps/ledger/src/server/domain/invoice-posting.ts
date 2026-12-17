/**
 * Everything that posts an invoice or credit note (docs/ledger/SPEC.md 4.4, 4.5.1, 4.5.2, 4.5.6):
 *
 *   send         number, post, view link, and the email queued in the same transaction
 *   mark as sent number and post without email, for an invoice sent another way
 *   resend       a new email and link for a sent invoice; every live link is renewed
 *   edit sent    only while its month is open and nothing is applied: reverse, then post again
 *   void         a reason, nothing applied, an open month: the reversing entry on the issue date
 *   apply credit an open credit note to an invoice of the same customer (no entry: both are AR)
 *
 * The number is taken inside the posting transaction, so a send that fails leaves no gap. Two
 * sends of one draft lock the same row; the second finds it sent and stops.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { formatCents, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { notePulseLedgerChange } from './pulse-jobs';
import { logActivity } from './activity';
import { creditNoteIssued, invoiceSent, type EntryDraft } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import {
  assertMonthOpen,
  customerFacts,
  kindWord,
  lockInvoice,
  postingLines,
  prepareDocument,
  ratesInUse,
  takeBillTo,
  takeDocumentNumber,
  writeHeader,
  writeLines,
  type InvoiceHead,
  type InvoiceInput,
} from './invoice-core';
import { queueInvoiceEmail, type EmailWords } from './invoice-email';
import { issuePublicLink, renewPublicLinks } from './public-links';
import { lockInvoices, refreshInvoice, settlePromises } from './receivable-core';
import { orgToday } from './invoices';
import { enqueueSync } from './sync-outbox';
import { holdWmsBillForSend, wmsSendBlock, type HeldWmsBill } from './wms-bills';
import type { DomainContext } from './_shared';

export interface SendResult {
  readonly id: string;
  readonly number: string;
  readonly entryNumber: string;
  /** The queued email, delivered after commit. Null for "Mark as sent". */
  readonly emailId: string | null;
  /** The view link token, shown once (never stored). */
  readonly token: string;
}

const CLOSED_EDIT = 'This invoice is in a closed month. Make a credit note instead.';

async function entryFor(
  tx: Transaction,
  ctx: DomainContext,
  head: Pick<InvoiceHead, 'id' | 'kind' | 'customerId' | 'issueDate' | 'totalCents'>,
): Promise<EntryDraft> {
  const lines = await postingLines(tx, ctx, head.id);
  const doc = {
    id: head.id,
    customerId: head.customerId,
    date: head.issueDate,
    totalCents: head.totalCents,
    lines,
  };
  return head.kind === 'invoice' ? invoiceSent(doc) : creditNoteIssued(doc);
}

async function post(tx: Transaction, ctx: DomainContext, head: InvoiceHead, activityId: string) {
  const posted = await postEntry(tx, ctx, await entryFor(tx, ctx, head), {
    activityId,
    isSample: head.isSample,
  });
  await tx.execute(
    sql`update ledger.invoices set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${head.id}::uuid`,
  );
  return posted;
}

/**
 * Sends (email) or marks as sent (no email) one draft. For a credit note this issues it: status
 * `open`, credit left to apply.
 */
export const sendInvoice = scoped(async function sendInvoice(
  ctx: DomainContext,
  id: string,
  options: { readonly email: boolean; readonly version?: number | null },
): Promise<SendResult> {
  await requireRight(ctx, 'invoice:write');
  try {
    // A draft from a WMS bill is sent with the bill held, so WMS cannot change it mid send, on one
    // transaction that also read the bill (F-119).
    return await holdWmsBillForSend(ctx, id, (tx, wmsBill) => sendInTx(tx, ctx, id, { ...options, wmsBill }));
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * The send inside the caller's transaction (a dispute resolved with a credit note issues it in the
 * same transaction as the resolution). Rights are the caller's job.
 */
export const sendInTx = scoped(async function sendInTx(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  options: {
    readonly email: boolean;
    readonly version?: number | null;
    readonly words?: EmailWords | null;
    /** The WMS bill `holdWmsBillForSend` read and holds; a draft from a WMS bill is not sent without it. */
    readonly wmsBill?: HeldWmsBill | null;
  },
): Promise<SendResult> {
  const head = await lockInvoice(tx, ctx, id);
  if (head.status !== 'draft')
    throw conflict(
      `This ${kindWord(head.kind)} is already sent as ${head.number}. Use Resend to send it again.`,
    );
  if (options.version != null && options.version !== head.version)
    throw conflict('Someone else changed this invoice. Here is the new one.');
  // A draft from a WMS bill goes out only while the bill is approved with the amounts it shows (F-119).
  const blocked = await wmsSendBlock(tx, ctx, id, options.wmsBill ?? null);
  if (blocked) throw conflict(blocked);
  const lines = await postingLines(tx, ctx, id);
  if (lines.length === 0) throw invalid(`Add a line before you send this ${kindWord(head.kind)}.`);
  if (head.totalCents <= ZERO) {
    throw invalid(
      head.kind === 'invoice'
        ? 'An invoice needs a total above zero. To take money off, make a credit note.'
        : 'A credit note needs a total above zero.',
    );
  }
  const customer = await customerFacts(tx, ctx, head.customerId);
  if (options.email && customer.billingEmails.length === 0) {
    throw invalid(`${customer.name} has no invoice email yet. Add one on the customer, or use Mark as sent.`);
  }
  await assertMonthOpen(tx, ctx, head.issueDate);
  const number = await takeDocumentNumber(tx, ctx, head.kind);
  const sendNo = options.email ? head.sendCount + 1 : head.sendCount;
  await tx.execute(
    sql`update ledger.invoices
               set number = ${number}, status = ${head.kind === 'invoice' ? 'sent' : 'open'}, sent_at = now(), sent_by = ${ctx.actorKind === 'user' ? ctx.userId : null}::uuid,
                   send_count = ${sendNo}, version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  // The header is kept as sent (AF-32): a later customer edit never rewrites this invoice.
  await takeBillTo(tx, ctx, id);
  const verb =
    head.kind === 'credit_note'
      ? 'credit_note.issued'
      : options.email
        ? 'invoice.sent'
        : 'invoice.marked_sent';
  const activityId = await logActivity(tx, ctx, {
    verb,
    entityType: head.kind,
    entityId: id,
    after: {
      number,
      totalCents: head.totalCents.toString(),
      to: options.email ? customer.billingEmails : [],
    },
  });
  const posted = await post(tx, ctx, { ...head, number }, activityId);
  const token = await issuePublicLink(tx, ctx, id);
  const emailId = options.email ? await queueInvoiceEmail(tx, ctx, id, sendNo, options.words ?? null) : null;
  await notePulseLedgerChange(tx, ctx, id);
  return { id, number, entryNumber: posted.number, emailId, token };
}, 1);

/** Sends a sent invoice again: a new email and link, and every live link renewed (4.5.8). */
export const resendInvoice = scoped(async function resendInvoice(
  ctx: DomainContext,
  id: string,
): Promise<{ readonly emailId: string; readonly token: string }> {
  await requireRight(ctx, 'invoice:write');
  return db.transaction(async (tx) => {
    const head = await lockInvoice(tx, ctx, id);
    if (head.status === 'draft') throw conflict(`This ${kindWord(head.kind)} is a draft. Send it first.`);
    if (head.status === 'void') throw conflict(`A void ${kindWord(head.kind)} is not sent again.`);
    const customer = await customerFacts(tx, ctx, head.customerId);
    if (customer.billingEmails.length === 0)
      throw invalid(`${customer.name} has no invoice email yet. Add one on the customer first.`);
    const sendNo = head.sendCount + 1;
    await tx.execute(
      sql`update ledger.invoices set send_count = ${sendNo}, sent_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await renewPublicLinks(tx, ctx, id);
    const token = await issuePublicLink(tx, ctx, id);
    const emailId = await queueInvoiceEmail(tx, ctx, id, sendNo);
    await logActivity(tx, ctx, {
      verb: `${head.kind === 'invoice' ? 'invoice' : 'credit_note'}.resent`,
      entityType: head.kind,
      entityId: id,
      after: { to: customer.billingEmails, send: sendNo },
    });
    return { emailId, token };
  });
});

/** A fresh view link for "Copy link". Every link is an activity row. */
export const newViewLink = scoped(async function newViewLink(
  ctx: DomainContext,
  id: string,
): Promise<string> {
  await requireRight(ctx, 'invoice:write');
  return db.transaction(async (tx) => {
    const head = await lockInvoice(tx, ctx, id);
    if (head.status === 'draft') throw conflict('A draft has no view link yet. Send it first.');
    const token = await issuePublicLink(tx, ctx, id);
    await logActivity(tx, ctx, { verb: `${head.kind}.link_made`, entityType: head.kind, entityId: id });
    return token;
  });
});

function nothingApplied(head: InvoiceHead): boolean {
  return head.appliedCents === ZERO && head.creditedCents === ZERO && head.writtenOffCents === ZERO;
}

/**
 * Changes a sent invoice while its month is open and nothing is applied (4.5.1, no silent edits):
 * logs before and after, reverses the last entry and posts the new one. Resent only when asked.
 */
export const editSentInvoice = scoped(async function editSentInvoice(
  ctx: DomainContext,
  id: string,
  input: InvoiceInput,
  version: number,
  options: { readonly resend?: boolean } = {},
): Promise<{ readonly emailId: string | null; readonly token: string | null }> {
  await requireRight(ctx, 'invoice:write');
  try {
    return await db.transaction(async (tx) => {
      const head = await lockInvoice(tx, ctx, id);
      if (head.status === 'draft') throw conflict('This is a draft. Save it instead.');
      if (!(head.status === 'sent' || head.status === 'open') || !nothingApplied(head)) {
        throw conflict(
          `Something is already applied to this ${kindWord(head.kind)}, so it cannot change. Make a credit note instead.`,
        );
      }
      if (head.version !== version) throw conflict('Someone else changed this invoice. Here is the new one.');
      const disputed = await tx.execute(
        sql`select 1 from ledger.disputes where org_id = ${ctx.orgId}::uuid and invoice_id = ${id}::uuid limit 1`,
      );
      if (disputed.rows.length > 0)
        throw conflict(
          `${head.number} has a dispute on a line, so its lines cannot change. Resolve the dispute with a credit note instead.`,
        );
      // The customer already has this number and its view link: they must never open someone else's.
      if (input.customerId !== head.customerId)
        throw conflict(
          `${head.number} was already sent to ${head.customerName}, so its customer cannot change. Void it and make a new one.`,
        );
      await assertMonthOpen(tx, ctx, head.issueDate, CLOSED_EDIT);
      await assertMonthOpen(tx, ctx, input.issueDate, CLOSED_EDIT);
      const before = await tx.execute<{ lines: unknown }>(
        sql`select json_agg(json_build_object('description', description, 'quantity', quantity, 'unitPrice', unit_price, 'amountCents', amount_cents::text, 'taxCents', tax_cents::text) order by position) as lines
              from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and invoice_id = ${id}::uuid`,
      );
      const doc = await prepareDocument(tx, ctx, input, await ratesInUse(tx, ctx, id));
      if (doc.lines.length === 0 || doc.totalCents <= ZERO)
        throw invalid(`A sent ${kindWord(head.kind)} keeps a total above zero. To cancel it, void it.`);
      await writeHeader(tx, ctx, id, doc, version);
      await writeLines(tx, ctx, id, doc.lines);
      const activityId = await logActivity(tx, ctx, {
        verb: `${head.kind}.edited`,
        entityType: head.kind,
        entityId: id,
        before: {
          issueDate: head.issueDate,
          dueDate: head.dueDate,
          totalCents: head.totalCents.toString(),
          lines: before.rows[0]?.lines ?? [],
        },
        after: {
          issueDate: doc.issueDate,
          dueDate: doc.dueDate,
          totalCents: doc.totalCents.toString(),
          lines: doc.lines.map((line) => ({
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            amountCents: line.amountCents.toString(),
            taxCents: line.taxCents.toString(),
          })),
        },
      });
      if (head.lastEntryId)
        await reverseEntry(tx, ctx, head.lastEntryId, { activityId, isSample: head.isSample });
      await post(
        tx,
        ctx,
        { ...head, customerId: doc.customerId, issueDate: doc.issueDate, totalCents: doc.totalCents },
        activityId,
      );
      await notePulseLedgerChange(tx, ctx, id);
      if (!options.resend) return { emailId: null, token: null };
      const customer = await customerFacts(tx, ctx, doc.customerId);
      if (customer.billingEmails.length === 0)
        throw invalid(`${customer.name} has no invoice email yet. Save without sending, or add one first.`);
      const sendNo = head.sendCount + 1;
      await tx.execute(
        sql`update ledger.invoices set send_count = ${sendNo}, sent_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      // A changed invoice that goes out again is new paper: it is made out to the customer as they are now.
      await takeBillTo(tx, ctx, id);
      await renewPublicLinks(tx, ctx, id);
      const token = await issuePublicLink(tx, ctx, id);
      return { emailId: await queueInvoiceEmail(tx, ctx, id, sendNo), token };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Voids a sent invoice or an open credit note: a reason, nothing applied, an open month. */
export const voidInvoice = scoped(async function voidInvoice(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  const why = reason.trim();
  if (why.length < 3) throw invalid('Say why it is void.', { reason: 'Say why.' });
  try {
    await db.transaction(async (tx) => {
      const head = await lockInvoice(tx, ctx, id);
      if (head.status === 'draft') throw conflict('A draft is deleted, not voided.');
      if (head.status === 'void') throw conflict(`This ${kindWord(head.kind)} is already void.`);
      if (!nothingApplied(head))
        throw conflict(
          `Something is applied to this ${kindWord(head.kind)}. Remove it first, or make a credit note instead.`,
        );
      await assertMonthOpen(tx, ctx, head.issueDate, head.kind === 'invoice' ? CLOSED_EDIT : undefined);
      await tx.execute(
        sql`update ledger.invoices set status = 'void', voided_at = now(), voided_by = ${ctx.actorKind === 'user' ? ctx.userId : null}::uuid, void_reason = ${why.slice(0, 500)},
                   version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await tx.execute(
        sql`update ledger.invoice_sources set active = false, updated_at = now() where org_id = ${ctx.orgId}::uuid and invoice_id = ${id}::uuid`,
      );
      const activityId = await logActivity(tx, ctx, {
        verb: `${head.kind}.voided`,
        entityType: head.kind,
        entityId: id,
        before: { status: head.status },
        after: { status: 'void', reason: why },
      });
      await notePulseLedgerChange(tx, ctx, id);
      if (head.lastEntryId) {
        const reversed = await reverseEntry(tx, ctx, head.lastEntryId, {
          activityId,
          date: head.issueDate,
          isSample: head.isSample,
        });
        await tx.execute(
          sql`update ledger.invoices set last_entry_id = ${reversed.entryId}::uuid, posting_seq = ${reversed.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
        );
      }
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * Applies an open credit note to an invoice of the same customer (4.5.6): a
 * `payment_applications` row with `credit_note_id`, and no new entry, because both sides are AR.
 */
export const applyCreditNote = scoped(async function applyCreditNote(
  ctx: DomainContext,
  creditNoteId: string,
  invoiceId: string,
  amountCents: Cents,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (amountCents <= ZERO) throw invalid('Apply an amount above zero.', { amount: 'Above zero.' });
  const today = await orgToday(ctx);
  await db.transaction((tx) => applyCreditInTx(tx, ctx, creditNoteId, invoiceId, amountCents, today));
});

/** The application inside the caller's transaction, dated the latest of `today` and both documents' dates. */
export const applyCreditInTx = scoped(async function applyCreditInTx(
  tx: Transaction,
  ctx: DomainContext,
  creditNoteId: string,
  invoiceId: string,
  amountCents: Cents,
  today: string,
): Promise<void> {
  if (amountCents <= ZERO) throw invalid('Apply an amount above zero.', { amount: 'Above zero.' });
  const heads = await lockInvoices(tx, ctx, [creditNoteId, invoiceId]);
  const note = heads.get(creditNoteId)!;
  const invoice = heads.get(invoiceId)!;
  if (note.kind !== 'credit_note' || note.status !== 'open')
    throw conflict('Only an open credit note can be applied.');
  if (invoice.kind !== 'invoice' || !['sent', 'partially_paid'].includes(invoice.status))
    throw conflict('A credit note is applied to an open invoice.');
  if (note.customerId !== invoice.customerId)
    throw invalid('A credit note is applied to an invoice of the same customer.');
  if (amountCents > note.balanceCents)
    throw invalid(`Only ${formatCents(note.balanceCents)} of this credit note is left.`, {
      amount: 'Too much.',
    });
  if (amountCents > invoice.balanceCents)
    throw invalid(`${invoice.number} has ${formatCents(invoice.balanceCents)} left to pay.`, {
      amount: 'Too much.',
    });
  const appliedOn = [today, note.issueDate, invoice.issueDate].sort()[2]!;
  const applied = await tx.execute(
    sql`insert into ledger.payment_applications (org_id, credit_note_id, invoice_id, amount_cents, applied_on, created_by)
        values (${ctx.orgId}::uuid, ${creditNoteId}::uuid, ${invoiceId}::uuid, ${amountCents.toString()}::bigint, ${appliedOn}::date, ${ctx.actorKind === 'user' ? ctx.userId : null}::uuid)
        returning id`,
  );
  // No entry posts (both sides are receivables); QuickBooks needs a zero amount Payment linking them.
  await enqueueSync(tx, ctx, 'credit_application', (applied.rows[0] as { id: string }).id, appliedOn);
  await refreshInvoice(tx, ctx, invoiceId);
  await refreshInvoice(tx, ctx, creditNoteId);
  await logActivity(tx, ctx, {
    verb: 'credit_note.applied',
    entityType: 'credit_note',
    entityId: creditNoteId,
    after: { invoiceId, invoiceNumber: invoice.number, amountCents: amountCents.toString() },
  });
  await logActivity(tx, ctx, {
    verb: 'invoice.credited',
    entityType: 'invoice',
    entityId: invoiceId,
    after: { creditNoteId, creditNoteNumber: note.number, amountCents: amountCents.toString() },
  });
  await settlePromises(tx, ctx, invoice.customerId);
}, 1);
