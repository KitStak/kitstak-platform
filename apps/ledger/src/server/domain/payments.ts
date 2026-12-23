/**
 * Money received (docs/ledger/SPEC.md 4.4, 4.6.5): payments with the apply grid, unapplied credits
 * applied later, applications removed, and refunds of a credit.
 *
 *   record payment   Dr Payments not deposited yet (or the bank); Cr AR for each application,
 *                    Cr Customer credits for the rest. Each application is dated the payment date.
 *   apply credit     Dr Customer credits; Cr AR, dated the day it is applied (its own entry).
 *   remove           the application counts on no date: the entry that made it is undone on its
 *                    own date (Dr AR; Cr Customer credits), and the money is a credit again.
 *   refund           of an unapplied payment: Dr Customer credits; Cr bank. Of an open credit
 *                    note: Dr AR; Cr bank.
 *
 * Every write locks the invoices it touches in id order, so two payments applied to one invoice
 * at once can never overpay it, and each refreshes the stored balances from their rows.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { allocationProblem } from '@/lib/calc/allocation';
import { formatIsoDate } from '@/lib/dates';
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/ledger-enums';
import { formatCents, inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { assertMonthOpen, customerFacts, lockInvoice } from './invoice-core';
import { publishInvoicePaid } from './invoice-events';
import { orgToday } from './invoices';
import { nextNumber } from './numbering';
import {
  applicationRemoved,
  creditApplied,
  creditNoteRefunded,
  paymentReceived,
  paymentVoided,
  refundPaid,
} from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import {
  checkAccount,
  checkDate,
  lockInvoices,
  lockPayment,
  refreshInvoice,
  refreshPayment,
  settlePromises,
  systemAccountId,
} from './receivable-core';
import { enqueueSync } from './sync-outbox';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export interface ApplicationInput {
  readonly invoiceId: string;
  readonly amountCents: Cents;
}

export interface PaymentInput {
  readonly customerId: string;
  readonly receivedOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly amountCents: Cents;
  /** Null: Payments not deposited yet. A bank account: "Deposited straight to the bank". */
  readonly depositToAccountId: string | null;
  readonly memo: string | null;
  readonly applications: readonly ApplicationInput[];
}

const BANK_SUBTYPES = ['bank'] as const;

/** Checks each application against its locked invoice: open, same customer, sent on or before the date, at most its balance. */
async function checkApplications(
  tx: Transaction,
  ctx: DomainContext,
  customerId: string,
  date: string,
  amountCents: Cents,
  applications: readonly ApplicationInput[],
) {
  const heads = await lockInvoices(
    tx,
    ctx,
    applications.map((app) => app.invoiceId),
  );
  const balances = new Map<string, Cents>();
  for (const [id, head] of heads) {
    if (head.kind !== 'invoice' || !['sent', 'partially_paid'].includes(head.status))
      throw conflict(`${head.number ?? 'That invoice'} is not open anymore. Refresh and pick again.`);
    if (head.customerId !== customerId)
      throw invalid(`${head.number} is for ${head.customerName}, not this customer.`);
    if (head.issueDate > date)
      throw invalid(
        `${head.number} is dated ${formatIsoDate(head.issueDate)}, after this payment. Date the payment on or after it, or keep the money as a credit and apply it later.`,
      );
    balances.set(id, head.balanceCents);
  }
  const problem = allocationProblem(amountCents, applications, balances);
  if (problem) throw invalid(problem, { applications: problem });
  return heads;
}

async function insertApplication(
  tx: Transaction,
  ctx: DomainContext,
  paymentId: string,
  app: ApplicationInput,
  date: string,
): Promise<string> {
  const result = await tx.execute<{ id: string }>(
    sql`insert into ledger.payment_applications (org_id, payment_id, invoice_id, amount_cents, applied_on, created_by)
        values (${ctx.orgId}::uuid, ${paymentId}::uuid, ${app.invoiceId}::uuid, ${app.amountCents.toString()}::bigint, ${date}::date, ${actorUserId(ctx)}::uuid)
        returning id`,
  );
  return result.rows[0]!.id;
}

/** Records a payment and applies it as split. Returns its id and number. */
export const recordPayment = scoped(async function recordPayment(
  ctx: DomainContext,
  input: PaymentInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string; readonly number: string }> {
  await requireRight(ctx, 'payment:record');
  try {
    return await db.transaction((tx) => recordPaymentInTx(tx, ctx, input, options));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** The payment inside the caller's transaction (bank matching records one from a bank line). The caller checks the right. */
export const recordPaymentInTx = scoped(async function recordPaymentInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: PaymentInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string; readonly number: string }> {
  if (input.amountCents <= ZERO || !inCentsBounds(input.amountCents))
    throw invalid('Type the amount received, above zero.', { amount: 'Above zero.' });
  if (!PAYMENT_METHODS.includes(input.method))
    throw invalid('Pick how they paid.', { method: 'Pick how they paid.' });
  const receivedOn = checkDate(input.receivedOn, 'receivedOn');
  const customer = await customerFacts(tx, ctx, input.customerId);
  await assertMonthOpen(tx, ctx, receivedOn);
  const depositTo = input.depositToAccountId
    ? await checkAccount(
        tx,
        ctx,
        input.depositToAccountId,
        { subtypes: [...BANK_SUBTYPES, 'undeposited'] },
        'depositTo',
        'a bank account or Payments not deposited yet',
      )
    : await systemAccountId(tx, ctx, 'undeposited');
  const applications = input.applications.filter((app) => app.amountCents > ZERO);
  const heads = await checkApplications(
    tx,
    ctx,
    input.customerId,
    receivedOn,
    input.amountCents,
    applications,
  );
  const applied = applications.reduce((sum, app) => sum + app.amountCents, ZERO);
  const number = await nextNumber(tx, ctx, 'payment');
  const by = actorUserId(ctx);
  const inserted = await tx.execute<{ id: string }>(
    sql`insert into ledger.payments (org_id, kind, number, customer_id, received_on, method, reference, amount_cents, deposit_to_account_id, unapplied_cents, memo, source, is_sample, created_by, updated_by)
            values (${ctx.orgId}::uuid, 'received', ${number}, ${input.customerId}::uuid, ${receivedOn}::date, ${input.method}, ${textOrNull(input.reference)?.slice(0, 100) ?? null},
                    ${input.amountCents.toString()}::bigint, ${depositTo}::uuid, ${(input.amountCents - applied).toString()}::bigint, ${textOrNull(input.memo)?.slice(0, 1000) ?? null},
                    ${options.isSample ? 'sample' : 'manual'}, ${options.isSample ?? false}, ${by}::uuid, ${by}::uuid)
            returning id`,
  );
  const id = inserted.rows[0]!.id;
  for (const app of applications) await insertApplication(tx, ctx, id, app, receivedOn);
  const activityId = await logActivity(tx, ctx, {
    verb: 'payment.recorded',
    entityType: 'payment',
    entityId: id,
    after: {
      number,
      customer: customer.name,
      amountCents: input.amountCents.toString(),
      unappliedCents: (input.amountCents - applied).toString(),
      applications: applications.map((app) => ({
        invoiceId: app.invoiceId,
        number: heads.get(app.invoiceId)?.number ?? null,
        amountCents: app.amountCents.toString(),
      })),
    },
  });
  const posted = await postEntry(
    tx,
    ctx,
    paymentReceived({
      id,
      customerId: input.customerId,
      date: receivedOn,
      amountCents: input.amountCents,
      applications,
      depositTo: { id: depositTo },
    }),
    { activityId, isSample: options.isSample },
  );
  await tx.execute(
    sql`update ledger.payments set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  for (const app of applications) {
    await refreshInvoice(tx, ctx, app.invoiceId);
    await publishInvoicePaid(tx, ctx, { invoiceId: app.invoiceId, paymentId: id, on: receivedOn });
    await logActivity(tx, ctx, {
      verb: 'invoice.paid',
      entityType: 'invoice',
      entityId: app.invoiceId,
      after: { paymentId: id, paymentNumber: number, amountCents: app.amountCents.toString() },
    });
  }
  await settlePromises(tx, ctx, input.customerId);
  return { id, number };
}, 1);

/** Applies a payment's unapplied credit to open invoices, dated `date` (4.4 "Unapplied credit applied later"). */
export const applyPaymentCredit = scoped(async function applyPaymentCredit(
  ctx: DomainContext,
  paymentId: string,
  applications: readonly ApplicationInput[],
  date?: string | null,
): Promise<void> {
  await requireRight(ctx, 'payment:record');
  const wanted = applications.filter((app) => app.amountCents > ZERO);
  if (wanted.length === 0)
    throw invalid('Type an amount for at least one invoice.', { applications: 'Type an amount.' });
  const appliedOn = date ?? (await orgToday(ctx));
  try {
    await db.transaction(async (tx) => {
      const payment = await lockPayment(tx, ctx, paymentId);
      if (payment.kind !== 'received') throw conflict('A refund is not applied to invoices.');
      if (payment.voided) throw conflict(`${payment.number ?? 'This payment'} is void, so it pays nothing.`);
      checkDate(appliedOn, 'appliedOn', [
        {
          date: payment.receivedOn,
          why: `Apply it on or after the payment date, ${formatIsoDate(payment.receivedOn)}.`,
        },
      ]);
      await assertMonthOpen(tx, ctx, appliedOn);
      const heads = await checkApplications(
        tx,
        ctx,
        payment.customerId,
        appliedOn,
        payment.unappliedCents,
        wanted,
      );
      const activityId = await logActivity(tx, ctx, {
        verb: 'payment.applied',
        entityType: 'payment',
        entityId: paymentId,
        after: {
          appliedOn,
          applications: wanted.map((app) => ({
            invoiceId: app.invoiceId,
            number: heads.get(app.invoiceId)?.number ?? null,
            amountCents: app.amountCents.toString(),
          })),
        },
      });
      for (const app of wanted) {
        const appId = await insertApplication(tx, ctx, paymentId, app, appliedOn);
        await postEntry(
          tx,
          ctx,
          creditApplied({
            id: appId,
            customerId: payment.customerId,
            invoiceId: app.invoiceId,
            date: appliedOn,
            amountCents: app.amountCents,
          }),
          { activityId, isSample: payment.isSample },
        );
        await refreshInvoice(tx, ctx, app.invoiceId);
        await publishInvoicePaid(tx, ctx, { invoiceId: app.invoiceId, paymentId, on: appliedOn });
        await logActivity(tx, ctx, {
          verb: 'invoice.paid',
          entityType: 'invoice',
          entityId: app.invoiceId,
          after: { paymentId, paymentNumber: payment.number, amountCents: app.amountCents.toString() },
        });
      }
      await refreshPayment(tx, ctx, paymentId);
      await settlePromises(tx, ctx, payment.customerId);
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * Removes one application (a mistake) while its month is open (4.6.5). A payment application puts
 * the money back as the customer's credit; a credit note application puts it back on the note.
 */
export const removeApplication = scoped(async function removeApplication(
  ctx: DomainContext,
  applicationId: string,
): Promise<void> {
  if (!isUuid(applicationId)) throw notFound('That application');
  try {
    await db.transaction(async (tx) => {
      const found = await tx.execute<{
        id: string;
        payment_id: string | null;
        credit_note_id: string | null;
        invoice_id: string;
        amount: string;
        applied_on: string;
        removed_at: string | null;
      }>(
        sql`select id, payment_id, credit_note_id, invoice_id, amount_cents::text as amount, applied_on::text, removed_at::text
              from ledger.payment_applications where org_id = ${ctx.orgId}::uuid and id = ${applicationId}::uuid for update`,
      );
      const app = found.rows[0];
      if (!app) throw notFound('That application');
      await requireRight(ctx, app.payment_id ? 'payment:record' : 'invoice:write');
      if (app.removed_at) throw conflict('This was already removed.');
      const invoice = await lockInvoice(tx, ctx, app.invoice_id);
      const amount = BigInt(app.amount);
      await assertMonthOpen(
        tx,
        ctx,
        app.applied_on,
        `The month of this application is closed, so it stays. Make a credit note or a refund instead.`,
      );
      let activityId: string;
      if (app.payment_id) {
        const payment = await lockPayment(tx, ctx, app.payment_id);
        await assertMonthOpen(
          tx,
          ctx,
          payment.receivedOn,
          `The month of ${payment.number} is closed, so its applications stay.`,
        );
        activityId = await logActivity(tx, ctx, {
          verb: 'payment.unapplied',
          entityType: 'payment',
          entityId: payment.id,
          after: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.number,
            amountCents: app.amount,
            appliedOn: app.applied_on,
          },
        });
        const own = await tx.execute<{ id: string }>(
          sql`select id from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and source_type = 'application' and source_id = ${app.id}::uuid and reverses_entry_id is null order by posting_seq limit 1`,
        );
        if (own.rows[0])
          await reverseEntry(tx, ctx, own.rows[0].id, {
            activityId,
            date: app.applied_on,
            isSample: payment.isSample,
          });
        else
          await postEntry(
            tx,
            ctx,
            applicationRemoved({
              id: app.id,
              customerId: payment.customerId,
              invoiceId: invoice.id,
              date: app.applied_on,
              amountCents: amount,
            }),
            { activityId, isSample: payment.isSample },
          );
      } else {
        await enqueueSync(tx, ctx, 'credit_application', app.id, app.applied_on);
        activityId = await logActivity(tx, ctx, {
          verb: 'credit_note.unapplied',
          entityType: 'credit_note',
          entityId: app.credit_note_id,
          after: { invoiceId: invoice.id, invoiceNumber: invoice.number, amountCents: app.amount },
        });
        await lockInvoice(tx, ctx, app.credit_note_id!);
      }
      await tx.execute(
        sql`update ledger.payment_applications set removed_at = now(), removed_by = ${actorUserId(ctx)}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${app.id}::uuid`,
      );
      await refreshInvoice(tx, ctx, invoice.id);
      if (app.payment_id) await refreshPayment(tx, ctx, app.payment_id);
      else await refreshInvoice(tx, ctx, app.credit_note_id!);
      await logActivity(tx, ctx, {
        verb: 'invoice.unpaid',
        entityType: 'invoice',
        entityId: invoice.id,
        after: { amountCents: app.amount },
        meta: { activityId },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

export interface RefundInput {
  /** What is paid back: an unapplied payment or an open credit note. */
  readonly from: { readonly kind: 'payment' | 'credit_note'; readonly id: string };
  readonly amountCents: Cents;
  readonly refundedOn: string;
  /** The bank account the money left from. */
  readonly bankAccountId: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly memo: string | null;
}

/** Pays a credit back to the customer (4.4 "Refund of a customer credit", 4.5.6). */
export const refundCredit = scoped(async function refundCredit(
  ctx: DomainContext,
  input: RefundInput,
): Promise<{ readonly id: string; readonly number: string }> {
  await requireRight(ctx, 'payment:record');
  if (input.amountCents <= ZERO)
    throw invalid('Type the amount paid back, above zero.', { amount: 'Above zero.' });
  if (!PAYMENT_METHODS.includes(input.method))
    throw invalid('Pick how you paid it back.', { method: 'Pick how you paid it back.' });
  try {
    return await db.transaction(async (tx) => {
      const bank = await checkAccount(
        tx,
        ctx,
        input.bankAccountId,
        { subtypes: BANK_SUBTYPES },
        'bankAccountId',
        'the bank account the money left from',
      );
      let customerId: string;
      let sourceDate: string;
      let left: Cents;
      let sourceNumber: string | null;
      let isSample = false;
      if (input.from.kind === 'payment') {
        const payment = await lockPayment(tx, ctx, input.from.id);
        if (payment.kind !== 'received') throw conflict('Only a payment received can be refunded.');
        if (payment.voided)
          throw conflict(`${payment.number ?? 'This payment'} is void, so there is nothing to pay back.`);
        customerId = payment.customerId;
        sourceDate = payment.receivedOn;
        left = payment.unappliedCents;
        sourceNumber = payment.number;
        isSample = payment.isSample;
      } else {
        const note = await lockInvoice(tx, ctx, input.from.id);
        if (note.kind !== 'credit_note' || note.status !== 'open')
          throw conflict('Only an open credit note can be refunded.');
        customerId = note.customerId;
        sourceDate = note.issueDate;
        left = note.balanceCents;
        sourceNumber = note.number;
        isSample = note.isSample;
      }
      if (input.amountCents > left)
        throw invalid(`Only ${formatCents(left)} of ${sourceNumber ?? 'this credit'} is left to pay back.`, {
          amount: 'Too much.',
        });
      const refundedOn = checkDate(input.refundedOn, 'refundedOn', [
        { date: sourceDate, why: `Date the refund on or after ${formatIsoDate(sourceDate)}.` },
      ]);
      await assertMonthOpen(tx, ctx, refundedOn);
      const number = await nextNumber(tx, ctx, 'payment');
      const by = actorUserId(ctx);
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.payments (org_id, kind, number, customer_id, received_on, method, reference, amount_cents, deposit_to_account_id, unapplied_cents, memo,
                                         refund_of_payment_id, refund_of_credit_note_id, source, is_sample, created_by, updated_by)
            values (${ctx.orgId}::uuid, 'refund', ${number}, ${customerId}::uuid, ${refundedOn}::date, ${input.method}, ${textOrNull(input.reference)?.slice(0, 100) ?? null},
                    ${input.amountCents.toString()}::bigint, ${bank}::uuid, 0, ${textOrNull(input.memo)?.slice(0, 1000) ?? null},
                    ${input.from.kind === 'payment' ? input.from.id : null}::uuid, ${input.from.kind === 'credit_note' ? input.from.id : null}::uuid,
                    ${isSample ? 'sample' : 'manual'}, ${isSample}, ${by}::uuid, ${by}::uuid)
            returning id`,
      );
      const id = inserted.rows[0]!.id;
      const activityId = await logActivity(tx, ctx, {
        verb: 'payment.refunded',
        entityType: 'payment',
        entityId: id,
        after: { number, from: sourceNumber, amountCents: input.amountCents.toString() },
      });
      const entry =
        input.from.kind === 'payment'
          ? refundPaid({
              id,
              customerId,
              date: refundedOn,
              amountCents: input.amountCents,
              bank: { id: bank },
            })
          : creditNoteRefunded({
              id,
              customerId,
              creditNoteId: input.from.id,
              date: refundedOn,
              amountCents: input.amountCents,
              bank: { id: bank },
            });
      const posted = await postEntry(tx, ctx, entry, { activityId, isSample });
      await tx.execute(
        sql`update ledger.payments set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      if (input.from.kind === 'payment') await refreshPayment(tx, ctx, input.from.id);
      else await refreshInvoice(tx, ctx, input.from.id);
      return { id, number };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * Voids a payment received (a bounced check, money put on the wrong customer). Every application
 * it still pays is removed, so those invoices are owed again; applications that posted their own
 * entry are reversed on their own dates; then one entry takes the money back out of where it went,
 * dated the payment date. Refused while it sits on a deposit (void the deposit first), while a bank
 * line is matched to it (undo the match first), once part of it was paid back, or when its month
 * or the month of one of its applications is closed.
 */
export const voidPayment = scoped(async function voidPayment(
  ctx: DomainContext,
  paymentId: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'payment:record');
  const why = reason.trim().slice(0, 500);
  if (why === '') throw invalid('Say why it is void, for example "Check bounced".', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const payment = await lockPayment(tx, ctx, paymentId);
      const label = payment.number ?? 'This payment';
      if (payment.kind !== 'received') throw conflict('Only a payment received can be voided here.');
      if (payment.voided) throw conflict(`${label} is already void.`);
      if (payment.depositId) {
        const deposit = await tx.execute<{ deposited_on: string }>(
          sql`select deposited_on::text from ledger.deposits where org_id = ${ctx.orgId}::uuid and id = ${payment.depositId}::uuid`,
        );
        const on = deposit.rows[0]?.deposited_on;
        throw conflict(
          `${label} is on the deposit${on ? ` of ${formatIsoDate(on)}` : ''}. Void that deposit first, then this payment.`,
        );
      }
      const matched = await tx.execute(
        sql`select 1 from ledger.bank_matches where org_id = ${ctx.orgId}::uuid and entity_type = 'payment' and entity_id = ${paymentId}::uuid and removed_at is null limit 1`,
      );
      if (matched.rows.length > 0)
        throw conflict(`A bank line is matched to ${label}. Undo that match on Bank first, then void it.`);
      const refunds = await tx.execute<{ number: string | null }>(
        sql`select number from ledger.payments where org_id = ${ctx.orgId}::uuid and kind = 'refund' and refund_of_payment_id = ${paymentId}::uuid and voided_at is null limit 1`,
      );
      if (refunds.rows[0])
        throw conflict(
          `Part of ${label} was paid back as ${refunds.rows[0].number ?? 'a refund'}, so it stays. Take what is left off with a credit note instead.`,
        );
      await assertMonthOpen(
        tx,
        ctx,
        payment.receivedOn,
        `The month of ${label} is closed, so it stays. Record the bounced amount on a new invoice instead.`,
      );
      const apps = await tx.execute<{
        id: string;
        invoice_id: string;
        amount: string;
        applied_on: string;
        own_entry: string | null;
      }>(
        sql`select a.id, a.invoice_id, a.amount_cents::text as amount, a.applied_on::text,
                   (select e.id from ledger.journal_entries e where e.org_id = a.org_id and e.source_type = 'application' and e.source_id = a.id and e.reverses_entry_id is null order by e.posting_seq limit 1) as own_entry
              from ledger.payment_applications a
             where a.org_id = ${ctx.orgId}::uuid and a.payment_id = ${paymentId}::uuid and a.removed_at is null
             order by a.applied_on, a.id`,
      );
      for (const app of apps.rows)
        await assertMonthOpen(
          tx,
          ctx,
          app.applied_on,
          `${label} was applied in a closed month, so it stays. Record the bounced amount on a new invoice instead.`,
        );
      const invoiceIds = [...new Set(apps.rows.map((app) => app.invoice_id))];
      const heads = await lockInvoices(tx, ctx, invoiceIds);
      const by = actorUserId(ctx);
      const activityId = await logActivity(tx, ctx, {
        verb: 'payment.voided',
        entityType: 'payment',
        entityId: paymentId,
        before: {
          amountCents: payment.amountCents.toString(),
          applications: apps.rows.map((app) => ({
            invoiceId: app.invoice_id,
            number: heads.get(app.invoice_id)?.number ?? null,
            amountCents: app.amount,
          })),
        },
        after: { reason: why },
      });
      for (const app of apps.rows) {
        if (app.own_entry)
          await reverseEntry(tx, ctx, app.own_entry, {
            activityId,
            date: app.applied_on,
            isSample: payment.isSample,
          });
      }
      const withPayment = apps.rows
        .filter((app) => !app.own_entry)
        .map((app) => ({ invoiceId: app.invoice_id, amountCents: BigInt(app.amount) }));
      await tx.execute(
        sql`update ledger.payment_applications set removed_at = now(), removed_by = ${by}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and payment_id = ${paymentId}::uuid and removed_at is null`,
      );
      const posted = await postEntry(
        tx,
        ctx,
        paymentVoided({
          id: paymentId,
          customerId: payment.customerId,
          date: payment.receivedOn,
          amountCents: payment.amountCents,
          depositTo: { id: payment.depositToAccountId },
          applications: withPayment,
        }),
        { activityId, isSample: payment.isSample },
      );
      await tx.execute(
        sql`update ledger.payments set voided_at = now(), voided_by = ${by}::uuid, void_reason = ${why}, last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq}, updated_by = ${by}::uuid
             where org_id = ${ctx.orgId}::uuid and id = ${paymentId}::uuid`,
      );
      await refreshPayment(tx, ctx, paymentId);
      for (const invoiceId of invoiceIds) {
        await refreshInvoice(tx, ctx, invoiceId);
        await logActivity(tx, ctx, {
          verb: 'invoice.unpaid',
          entityType: 'invoice',
          entityId: invoiceId,
          after: { paymentNumber: payment.number, reason: why },
          meta: { activityId },
        });
      }
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
