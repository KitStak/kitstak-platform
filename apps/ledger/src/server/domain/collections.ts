/**
 * Collections work on an invoice (docs/ledger/SPEC.md 4.5.7, 4.6.3, 4.6.4):
 *
 *   write off   Dr Bad debt (or the expense account picked); Cr AR. Above the write off limit it
 *               waits for someone with `writeoff:approve`. An admin can reverse one while its month
 *               is open (the reversing entry on its own date, so it counts on no date).
 *   dispute     on one line; lowers the undisputed balance only. Resolved with a credit note for the
 *               agreed amount (issued and applied in the same transaction) or dropped (due again).
 *   promise     to pay by a date; reminders for its invoices pause while it is pending. Kept when the
 *               money comes in, missed after the grace days (the tick), which notifies the owner of
 *               collections for that customer and resumes reminders.
 *   call note   a line on the customer's collections history.
 *   reminders   switched off or on for one invoice.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { formatIsoDate } from '@/lib/dates';
import { lineTax, formatCents, ZERO, type Cents } from '@/lib/money';
import { promiseOutcome } from '@/lib/calc/reminders';
import { requireRight } from './access';
import { logActivity } from './activity';
import { applyCreditInTx, sendInTx } from './invoice-posting';
import {
  assertMonthOpen,
  insertDraft,
  lockInvoice,
  prepareDocument,
  type InvoiceLineInput,
} from './invoice-core';
import { orgToday } from './invoices';
import { writeOffPosted } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { checkAccount, checkDate, refreshInvoice } from './receivable-core';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

const OPEN = ['sent', 'partially_paid'];

/* ------------------------------------------------------------------ write offs */

export interface WriteOffInput {
  readonly invoiceId: string;
  readonly amountCents: Cents;
  readonly date: string;
  /** Null: Bad debt. */
  readonly accountId: string | null;
  readonly reason: string;
}

async function postWriteOff(
  tx: Transaction,
  ctx: DomainContext,
  row: {
    id: string;
    invoiceId: string;
    customerId: string;
    date: string;
    amountCents: Cents;
    accountId: string;
    isSample: boolean;
  },
  activityId: string,
) {
  const posted = await postEntry(
    tx,
    ctx,
    writeOffPosted({
      id: row.id,
      invoiceId: row.invoiceId,
      customerId: row.customerId,
      date: row.date,
      amountCents: row.amountCents,
      account: { id: row.accountId },
    }),
    { activityId, isSample: row.isSample },
  );
  await tx.execute(
    sql`update ledger.write_offs set status = 'posted', last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid`,
  );
  await refreshInvoice(tx, ctx, row.invoiceId);
}

/**
 * Writes off part or all of an invoice's balance (4.5.7), including any sales tax in it. Returns
 * the write off's id and whether it waits for approval.
 */
export const writeOffInvoice = scoped(async function writeOffInvoice(
  ctx: DomainContext,
  input: WriteOffInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string; readonly waiting: boolean }> {
  const access = await requireRight(ctx, 'collections:manage');
  const reason = input.reason.trim();
  if (reason.length < 3) throw invalid('Say why it is written off.', { reason: 'Say why.' });
  if (input.amountCents <= ZERO) throw invalid('Write off an amount above zero.', { amount: 'Above zero.' });
  try {
    return await db.transaction(async (tx) => {
      const invoice = await lockInvoice(tx, ctx, input.invoiceId);
      if (invoice.kind !== 'invoice' || !OPEN.includes(invoice.status))
        throw conflict('Only an open invoice can be written off.');
      if (input.amountCents > invoice.balanceCents)
        throw invalid(
          `${invoice.number} has ${formatCents(invoice.balanceCents)} left. Write off that much at most.`,
          { amount: 'Too much.' },
        );
      const date = checkDate(input.date, 'date', [
        {
          date: invoice.issueDate,
          why: `Date it on or after the invoice date, ${formatIsoDate(invoice.issueDate)}.`,
        },
      ]);
      await assertMonthOpen(tx, ctx, date);
      const accountId = input.accountId
        ? await checkAccount(
            tx,
            ctx,
            input.accountId,
            { types: ['expense'] },
            'accountId',
            'an expense account',
          )
        : (
            await tx.execute<{ id: string }>(
              sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = 'bad_debt'`,
            )
          ).rows[0]!.id;
      const settings = await tx.execute<{ limit: string }>(
        sql`select write_off_limit_cents::text as limit from ledger.settings where org_id = ${ctx.orgId}::uuid`,
      );
      const limit = BigInt(settings.rows[0]?.limit ?? '50000');
      const waiting = input.amountCents > limit && !access.rights.includes('writeoff:approve');
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.write_offs (org_id, invoice_id, write_off_date, amount_cents, account_id, reason, status, approved_by, is_sample, created_by)
            values (${ctx.orgId}::uuid, ${invoice.id}::uuid, ${date}::date, ${input.amountCents.toString()}::bigint, ${accountId}::uuid, ${reason.slice(0, 500)},
                    ${waiting ? 'waiting_approval' : 'posted'}, ${waiting ? null : actorUserId(ctx)}::uuid, ${options.isSample ?? invoice.isSample}, ${actorUserId(ctx)}::uuid)
            returning id`,
      );
      const id = inserted.rows[0]!.id;
      const activityId = await logActivity(tx, ctx, {
        verb: waiting ? 'writeoff.requested' : 'writeoff.posted',
        entityType: 'invoice',
        entityId: invoice.id,
        after: { writeOffId: id, amountCents: input.amountCents.toString(), reason, date },
      });
      if (!waiting)
        await postWriteOff(
          tx,
          ctx,
          {
            id,
            invoiceId: invoice.id,
            customerId: invoice.customerId,
            date,
            amountCents: input.amountCents,
            accountId,
            isSample: invoice.isSample,
          },
          activityId,
        );
      else
        await notifyApprovers(
          tx,
          ctx,
          invoice.number ?? 'an invoice',
          input.amountCents,
          invoice.number ?? invoice.id,
        );
      return { id, waiting };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Tells each person who can approve write offs that one is waiting. */
async function notifyApprovers(
  tx: Transaction,
  ctx: DomainContext,
  number: string,
  amountCents: Cents,
  ref: string,
): Promise<void> {
  await tx.execute(
    sql`insert into ledger.notifications (org_id, user_id, kind, params, url)
        select ${ctx.orgId}::uuid, r.user_id, 'writeoff.waiting', ${JSON.stringify({ number, amountCents: amountCents.toString() })}::jsonb, ${`/invoices/${encodeURIComponent(ref)}`}
          from ledger.member_roles r where r.org_id = ${ctx.orgId}::uuid and r.role in ('owner', 'admin') and r.user_id is distinct from ${actorUserId(ctx)}::uuid`,
  );
}

type WriteOffRow = {
  id: string;
  invoice_id: string;
  status: string;
  amount: string;
  write_off_date: string;
  account_id: string;
  last_entry_id: string | null;
  is_sample: boolean;
  created_by: string | null;
};

async function lockWriteOff(tx: Transaction, ctx: DomainContext, id: string): Promise<WriteOffRow> {
  if (!isUuid(id)) throw notFound('That write off');
  const found = await tx.execute<WriteOffRow>(
    sql`select id, invoice_id, status, amount_cents::text as amount, write_off_date::text, account_id, last_entry_id, is_sample, created_by
          from ledger.write_offs where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
  );
  if (!found.rows[0]) throw notFound('That write off');
  return found.rows[0];
}

/** Approves a write off above the limit, or turns it down. */
export const decideWriteOff = scoped(async function decideWriteOff(
  ctx: DomainContext,
  id: string,
  approve: boolean,
): Promise<void> {
  await requireRight(ctx, 'writeoff:approve');
  try {
    await db.transaction(async (tx) => {
      const row = await lockWriteOff(tx, ctx, id);
      if (row.status !== 'waiting_approval')
        throw conflict('This write off is not waiting for approval anymore.');
      const invoice = await lockInvoice(tx, ctx, row.invoice_id);
      const amount = BigInt(row.amount);
      if (!approve) {
        await tx.execute(
          sql`update ledger.write_offs set status = 'reversed', reversed_at = now(), reversed_by = ${actorUserId(ctx)}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'writeoff.declined',
          entityType: 'invoice',
          entityId: invoice.id,
          after: { writeOffId: id, amountCents: row.amount },
        });
        return;
      }
      if (!OPEN.includes(invoice.status) || amount > invoice.balanceCents)
        throw conflict(
          `${invoice.number} has ${formatCents(invoice.balanceCents)} left now, less than this write off. Turn it down and write off the rest instead.`,
        );
      await assertMonthOpen(tx, ctx, row.write_off_date);
      await tx.execute(
        sql`update ledger.write_offs set approved_by = ${actorUserId(ctx)}::uuid where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      const activityId = await logActivity(tx, ctx, {
        verb: 'writeoff.posted',
        entityType: 'invoice',
        entityId: invoice.id,
        after: { writeOffId: id, amountCents: row.amount, approved: true },
      });
      await postWriteOff(
        tx,
        ctx,
        {
          id,
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          date: row.write_off_date,
          amountCents: amount,
          accountId: row.account_id,
          isSample: row.is_sample,
        },
        activityId,
      );
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Reverses a posted write off while its month is open (an admin, 4.5.7). The invoice is due again. */
export const reverseWriteOff = scoped(async function reverseWriteOff(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'writeoff:approve');
  try {
    await db.transaction(async (tx) => {
      const row = await lockWriteOff(tx, ctx, id);
      if (row.status !== 'posted' || !row.last_entry_id)
        throw conflict('Only a posted write off can be reversed.');
      const invoice = await lockInvoice(tx, ctx, row.invoice_id);
      await assertMonthOpen(
        tx,
        ctx,
        row.write_off_date,
        'The month of this write off is closed, so it stays. Make a new invoice for the amount instead.',
      );
      const activityId = await logActivity(tx, ctx, {
        verb: 'writeoff.reversed',
        entityType: 'invoice',
        entityId: invoice.id,
        after: { writeOffId: id, amountCents: row.amount },
      });
      const reversed = await reverseEntry(tx, ctx, row.last_entry_id, {
        activityId,
        date: row.write_off_date,
        isSample: row.is_sample,
      });
      await tx.execute(
        sql`update ledger.write_offs set status = 'reversed', reversed_at = now(), reversed_by = ${actorUserId(ctx)}::uuid, last_entry_id = ${reversed.entryId}::uuid,
                   posting_seq = ${reversed.postingSeq}, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await refreshInvoice(tx, ctx, invoice.id);
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/* ------------------------------------------------------------------ disputes */

/** Opens a dispute on one line. `amountCents` null: the line total with its tax. */
export const openDispute = scoped(async function openDispute(
  ctx: DomainContext,
  input: {
    readonly invoiceLineId: string;
    readonly amountCents: Cents | null;
    readonly reason: string;
    readonly openedOn?: string | null;
  },
  options: { readonly isSample?: boolean } = {},
): Promise<string> {
  await requireRight(ctx, 'collections:manage');
  const reason = input.reason.trim();
  if (reason.length < 3)
    throw invalid('Say what the customer disputes.', { reason: 'Say what is disputed.' });
  if (!isUuid(input.invoiceLineId))
    throw invalid('Pick the line in dispute.', { invoiceLineId: 'Pick a line.' });
  try {
    return await db.transaction(async (tx) => {
      const found = await tx.execute<{
        invoice_id: string;
        amount: string;
        tax: string;
        description: string;
      }>(
        sql`select invoice_id, amount_cents::text as amount, tax_cents::text as tax, description from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and id = ${input.invoiceLineId}::uuid`,
      );
      const line = found.rows[0];
      if (!line) throw invalid('That line is not on an invoice here.', { invoiceLineId: 'Pick a line.' });
      const invoice = await lockInvoice(tx, ctx, line.invoice_id);
      if (invoice.kind !== 'invoice' || !OPEN.includes(invoice.status))
        throw conflict('Only a line of an open invoice can be disputed.');
      const lineTotal = BigInt(line.amount) + BigInt(line.tax);
      if (lineTotal <= ZERO) throw conflict('This line takes money off, so there is nothing to dispute.');
      const amount = input.amountCents ?? lineTotal;
      if (amount <= ZERO || amount > lineTotal)
        throw invalid(`A dispute on this line is above zero and at most ${formatCents(lineTotal)}.`, {
          amount: 'Too much.',
        });
      const today = await orgToday(ctx);
      const openedOn = checkDate(input.openedOn ?? today, 'openedOn', [
        { date: invoice.issueDate, why: 'A dispute opens on or after the invoice date.' },
      ]);
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.disputes (org_id, invoice_id, invoice_line_id, opened_on, amount_cents, reason, is_sample, created_by)
            values (${ctx.orgId}::uuid, ${invoice.id}::uuid, ${input.invoiceLineId}::uuid, ${openedOn}::date, ${amount.toString()}::bigint, ${reason.slice(0, 1000)}, ${options.isSample ?? invoice.isSample}, ${actorUserId(ctx)}::uuid)
            on conflict do nothing returning id`,
      );
      if (!inserted.rows[0]) throw conflict('This line already has an open dispute. Resolve it first.');
      await logActivity(tx, ctx, {
        verb: 'dispute.opened',
        entityType: 'invoice',
        entityId: invoice.id,
        after: {
          disputeId: inserted.rows[0].id,
          line: line.description,
          amountCents: amount.toString(),
          reason,
        },
      });
      return inserted.rows[0].id;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * The credit note line for an agreed amount on a line. A taxed line is credited with its own rate
 * when a net amount plus its tax lands exactly on the agreed amount; otherwise the amount is credited
 * as it is, without tax.
 */
export function creditLineFor(
  agreedCents: Cents,
  rateMillionths: number | null,
): { readonly netCents: Cents; readonly taxed: boolean } {
  if (!rateMillionths) return { netCents: agreedCents, taxed: false };
  const million = BigInt(1_000_000);
  const guess =
    (agreedCents * million + (million + BigInt(rateMillionths)) / BigInt(2)) /
    (million + BigInt(rateMillionths));
  for (const net of [guess, guess - BigInt(1), guess + BigInt(1)]) {
    if (net > ZERO && net + lineTax(net, rateMillionths) === agreedCents)
      return { netCents: net, taxed: true };
  }
  return { netCents: agreedCents, taxed: false };
}

const priceOf = (cents: Cents): string =>
  `${(cents / BigInt(100)).toString()}.${(cents % BigInt(100)).toString().padStart(2, '0')}`;

/**
 * Resolves a dispute (4.6.4). `credit`: a credit note for the agreed amount is issued and applied to
 * the invoice in one transaction (as much as the invoice still owes; any rest stays open on the
 * note). `drop`: the amount is due again.
 */
export const resolveDispute = scoped(async function resolveDispute(
  ctx: DomainContext,
  id: string,
  outcome: { readonly kind: 'credit'; readonly amountCents: Cents } | { readonly kind: 'drop' },
): Promise<{ readonly creditNoteId: string | null; readonly creditNoteNumber: string | null }> {
  await requireRight(ctx, 'collections:manage');
  if (outcome.kind === 'credit') await requireRight(ctx, 'invoice:write');
  if (!isUuid(id)) throw notFound('That dispute');
  try {
    return await db.transaction(async (tx) => {
      const found = await tx.execute<{
        id: string;
        invoice_id: string;
        invoice_line_id: string;
        status: string;
        amount: string;
        reason: string;
      }>(
        sql`select id, invoice_id, invoice_line_id, status, amount_cents::text as amount, reason from ledger.disputes where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
      );
      const dispute = found.rows[0];
      if (!dispute) throw notFound('That dispute');
      if (dispute.status !== 'open') throw conflict('This dispute is already resolved.');
      const invoice = await lockInvoice(tx, ctx, dispute.invoice_id);
      const today = await orgToday(ctx);
      const by = actorUserId(ctx);
      if (outcome.kind === 'drop') {
        await tx.execute(
          sql`update ledger.disputes set status = 'resolved_dropped', resolved_on = ${today}::date, resolved_by = ${by}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'dispute.resolved',
          entityType: 'invoice',
          entityId: invoice.id,
          after: { disputeId: id, outcome: 'dropped', amountCents: dispute.amount },
        });
        return { creditNoteId: null, creditNoteNumber: null };
      }
      if (outcome.amountCents <= ZERO || outcome.amountCents > BigInt(dispute.amount))
        throw invalid(
          `Credit an amount above zero and at most the ${formatCents(dispute.amount)} in dispute.`,
          { amount: 'Too much.' },
        );
      const lineRows = await tx.execute<{
        item_id: string | null;
        description: string;
        account_id: string;
        tax_rate_id: string | null;
        rate: number | null;
      }>(
        sql`select item_id, description, account_id, tax_rate_id, rate_millionths as rate from ledger.invoice_lines where org_id = ${ctx.orgId}::uuid and id = ${dispute.invoice_line_id}::uuid`,
      );
      const line = lineRows.rows[0]!;
      const credit = creditLineFor(outcome.amountCents, line.rate);
      const creditLine: InvoiceLineInput = {
        itemId: line.item_id,
        description: `Agreed credit: ${line.description}`.slice(0, 1000),
        quantity: '1',
        unitPrice: priceOf(credit.netCents),
        accountId: line.account_id,
        taxRateId: credit.taxed ? line.tax_rate_id : null,
        serviceDate: null,
      };
      const issueDate = today < invoice.issueDate ? invoice.issueDate : today;
      const doc = await prepareDocument(
        tx,
        ctx,
        {
          customerId: invoice.customerId,
          issueDate,
          termsId: null,
          dueDate: null,
          poNumber: null,
          memo: `Credit for ${invoice.number}: ${dispute.reason}`.slice(0, 2000),
          internalNote: null,
          lines: [creditLine],
        },
        line.tax_rate_id ? [line.tax_rate_id] : [],
      );
      const noteId = (await insertDraft(tx, ctx, 'credit_note', doc, {
        creditForInvoiceId: invoice.id,
        isSample: invoice.isSample,
      }))!;
      await logActivity(tx, ctx, {
        verb: 'credit_note.created',
        entityType: 'credit_note',
        entityId: noteId,
        after: { disputeId: id },
      });
      const sent = await sendInTx(tx, ctx, noteId, { email: false });
      const apply = outcome.amountCents < invoice.balanceCents ? outcome.amountCents : invoice.balanceCents;
      if (apply > ZERO) await applyCreditInTx(tx, ctx, noteId, invoice.id, apply, issueDate);
      await tx.execute(
        sql`update ledger.disputes set status = 'resolved_credited', resolved_on = ${today}::date, resolved_by = ${by}::uuid, credit_note_id = ${noteId}::uuid, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'dispute.resolved',
        entityType: 'invoice',
        entityId: invoice.id,
        after: {
          disputeId: id,
          outcome: 'credited',
          amountCents: outcome.amountCents.toString(),
          creditNoteNumber: sent.number,
        },
      });
      return { creditNoteId: noteId, creditNoteNumber: sent.number };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/* ------------------------------------------------------------------ promises */

export interface PromiseInput {
  readonly customerId: string;
  readonly invoiceIds: readonly string[];
  readonly promisedDate: string;
  /** Null: the whole balance of those invoices. */
  readonly amountCents: Cents | null;
  readonly note: string | null;
}

/** Records a promise to pay; reminders for those invoices pause while it is pending. */
export const makePromise = scoped(async function makePromise(
  ctx: DomainContext,
  input: PromiseInput,
  options: { readonly isSample?: boolean; readonly createdAt?: string } = {},
): Promise<string> {
  await requireRight(ctx, 'collections:manage');
  const ids = [...new Set(input.invoiceIds)].filter(isUuid);
  if (ids.length === 0)
    throw invalid('Pick the invoices they promise to pay.', { invoiceIds: 'Pick at least one invoice.' });
  if (input.amountCents !== null && input.amountCents <= ZERO)
    throw invalid('A promised amount is above zero, or leave it empty for the whole balance.', {
      amount: 'Above zero.',
    });
  const today = await orgToday(ctx);
  const promisedDate = checkDate(input.promisedDate, 'promisedDate', [
    { date: today, why: 'Pick today or a day to come.' },
  ]);
  try {
    return await db.transaction(async (tx) => {
      const found = await tx.execute<{
        id: string;
        customer_id: string;
        status: string;
        kind: string;
        balance: string;
        number: string | null;
      }>(
        sql`select id, customer_id, status, kind, balance_cents::text as balance, number from ledger.invoices
             where org_id = ${ctx.orgId}::uuid and deleted_at is null and id in (${sql.join(
               ids.map((id) => sql`${id}::uuid`),
               sql`, `,
             )})`,
      );
      if (found.rows.length !== ids.length) throw invalid('One of those invoices is not in this workspace.');
      let open = ZERO;
      for (const row of found.rows) {
        if (row.customer_id !== input.customerId || row.kind !== 'invoice' || !OPEN.includes(row.status))
          throw invalid(`${row.number ?? 'That invoice'} is not an open invoice of this customer.`);
        open += BigInt(row.balance);
      }
      if (input.amountCents !== null && input.amountCents > open)
        throw invalid(`Those invoices have ${formatCents(open)} left. Promise that much at most.`, {
          amount: 'Too much.',
        });
      await tx.execute(
        sql`update ledger.promises set status = 'cancelled', resolved_at = now(), updated_at = now()
             where org_id = ${ctx.orgId}::uuid and customer_id = ${input.customerId}::uuid and status = 'pending' and invoice_ids && ${sql.raw(`'{${ids.join(',')}}'::uuid[]`)}`,
      );
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.promises (org_id, customer_id, invoice_ids, promised_date, amount_cents, note, is_sample, created_by, created_at)
            values (${ctx.orgId}::uuid, ${input.customerId}::uuid, ${sql.raw(`'{${ids.join(',')}}'::uuid[]`)}, ${promisedDate}::date,
                    ${input.amountCents?.toString() ?? null}::bigint, ${textOrNull(input.note)?.slice(0, 1000) ?? null}, ${options.isSample ?? false}, ${actorUserId(ctx)}::uuid,
                    coalesce(${options.createdAt ?? null}::timestamptz, now()))
            returning id`,
      );
      const id = inserted.rows[0]!.id;
      await logActivity(tx, ctx, {
        verb: 'promise.made',
        entityType: 'customer',
        entityId: input.customerId,
        after: {
          promiseId: id,
          promisedDate,
          amountCents: input.amountCents?.toString() ?? null,
          invoices: found.rows.map((row) => row.number),
        },
      });
      for (const row of found.rows)
        await logActivity(tx, ctx, {
          verb: 'promise.made',
          entityType: 'invoice',
          entityId: row.id,
          after: { promiseId: id, promisedDate },
        });
      return id;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Cancels a pending promise (reminders resume). */
export const cancelPromise = scoped(async function cancelPromise(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'collections:manage');
  if (!isUuid(id)) throw notFound('That promise');
  await db.transaction(async (tx) => {
    const result = await tx.execute<{ customer_id: string }>(
      sql`update ledger.promises set status = 'cancelled', resolved_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid and status = 'pending' returning customer_id`,
    );
    if (!result.rows[0]) throw conflict('This promise is not pending anymore.');
    await logActivity(tx, ctx, {
      verb: 'promise.cancelled',
      entityType: 'customer',
      entityId: result.rows[0].customer_id,
      after: { promiseId: id },
    });
  });
});

/**
 * The tick step for promises (4.6.3): each pending promise is kept, missed, or left pending. A missed
 * promise notifies the customer's owner of collections (else the owners and admins) and its
 * reminders resume. Runs as Ledger itself, so it checks no right.
 */
export const checkPromises = scoped(async function checkPromises(
  ctx: DomainContext,
  today: string,
): Promise<{ readonly kept: number; readonly missed: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{
      id: string;
      customer_id: string;
      customer_name: string;
      promised_date: string;
      amount: string | null;
      grace: number;
      paid: string;
      balance: string;
      owner: string | null;
    }>(
      sql`select p.id, p.customer_id, c.name as customer_name, p.promised_date::text, p.amount_cents::text as amount, s.promise_grace_days as grace,
                 coalesce((select sum(a.amount_cents) from ledger.payment_applications a
                            where a.org_id = p.org_id and a.removed_at is null and a.invoice_id = any(p.invoice_ids) and a.created_at >= p.created_at
                              and a.applied_on <= p.promised_date + s.promise_grace_days), 0)::text as paid,
                 coalesce((select sum(i.balance_cents) from ledger.invoices i where i.org_id = p.org_id and i.id = any(p.invoice_ids) and i.status in ('sent', 'partially_paid')), 0)::text as balance,
                 cp.collections_owner_id as owner
            from ledger.promises p
            join ledger.settings s on s.org_id = p.org_id
            join core.customers c on c.id = p.customer_id
            left join ledger.customer_profiles cp on cp.org_id = p.org_id and cp.customer_id = p.customer_id
           where p.org_id = ${ctx.orgId}::uuid and p.status = 'pending'
           for update of p`,
    );
    let kept = 0;
    let missed = 0;
    for (const row of rows.rows) {
      const outcome = promiseOutcome({
        today,
        promisedDate: row.promised_date,
        graceDays: row.grace,
        amountCents: row.amount === null ? null : BigInt(row.amount),
        paidSinceCents: BigInt(row.paid),
        balanceNowCents: BigInt(row.balance),
      });
      if (outcome === 'pending') continue;
      await tx.execute(
        sql`update ledger.promises set status = ${outcome}, resolved_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: `promise.${outcome}`,
        entityType: 'customer',
        entityId: row.customer_id,
        after: { promiseId: row.id, promisedDate: row.promised_date },
      });
      if (outcome === 'kept') {
        kept += 1;
        continue;
      }
      missed += 1;
      const params = JSON.stringify({
        customer: row.customer_name,
        promisedDate: row.promised_date,
        amountCents: row.amount,
      });
      const url = `/customers/${row.customer_id}`;
      if (row.owner) {
        await tx.execute(
          sql`insert into ledger.notifications (org_id, user_id, kind, params, url) values (${ctx.orgId}::uuid, ${row.owner}::uuid, 'promise.missed', ${params}::jsonb, ${url})`,
        );
      } else {
        await tx.execute(
          sql`insert into ledger.notifications (org_id, user_id, kind, params, url)
              select ${ctx.orgId}::uuid, r.user_id, 'promise.missed', ${params}::jsonb, ${url} from ledger.member_roles r where r.org_id = ${ctx.orgId}::uuid and r.role in ('owner', 'admin', 'bookkeeper')`,
        );
      }
    }
    return { kept, missed };
  });
});

/* ------------------------------------------------------------------ notes and switches */

/** A call note on the customer's collections history. */
export const addCollectionNote = scoped(async function addCollectionNote(
  ctx: DomainContext,
  customerId: string,
  note: string,
): Promise<void> {
  await requireRight(ctx, 'collections:manage');
  const text = note.trim();
  if (text.length < 2) throw invalid('Write the note first.', { note: 'Write the note.' });
  if (!isUuid(customerId)) throw notFound('That customer');
  await db.transaction(async (tx) => {
    const found = await tx.execute(
      sql`select 1 from core.customers where org_id = ${ctx.orgId}::uuid and id = ${customerId}::uuid`,
    );
    if (!found.rows[0]) throw notFound('That customer');
    await logActivity(tx, ctx, {
      verb: 'collections.note',
      entityType: 'customer',
      entityId: customerId,
      after: { note: text.slice(0, 2000) },
    });
  });
});

/** Switches payment reminders off or on for one invoice. */
export const setInvoiceReminders = scoped(async function setInvoiceReminders(
  ctx: DomainContext,
  invoiceId: string,
  on: boolean,
): Promise<void> {
  await requireRight(ctx, 'collections:manage');
  await db.transaction(async (tx) => {
    const invoice = await lockInvoice(tx, ctx, invoiceId);
    if (invoice.kind !== 'invoice') throw conflict('Reminders are for invoices.');
    await tx.execute(
      sql`update ledger.invoices set reminders_enabled = ${on}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${invoiceId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: on ? 'invoice.reminders_on' : 'invoice.reminders_off',
      entityType: 'invoice',
      entityId: invoiceId,
    });
  });
});
