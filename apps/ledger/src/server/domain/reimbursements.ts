/**
 * Paying people back (docs/ledger/SPEC.md 4.4 "Reimbursement paid", 4.8): approved reimbursements are
 * paid alone or several at once in one bank payment (RP-1001). The payment posts Dr Owed to people;
 * Cr the bank, so Owed to people goes down by exactly what was paid. Ledger records the payment; it
 * does not move money.
 *
 * A payment recorded by mistake is voided: its entry is reversed on its own date and the expenses it
 * paid go back to "to pay back".
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { reimbursementTotal } from '@/lib/calc/expenses';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { lockExpenses } from './expense-core';
import { nextNumber } from './numbering';
import { reimbursementPaid } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export const REIMBURSEMENT_METHODS = ['ach', 'check', 'wire', 'card', 'cash'] as const;
export type ReimbursementMethod = (typeof REIMBURSEMENT_METHODS)[number];

export interface PayBackInput {
  readonly expenseIds: readonly string[];
  readonly paidOn: string;
  readonly accountId: string;
  readonly method: ReimbursementMethod;
  readonly reference: string | null;
  readonly memo: string | null;
}

export interface PayBackResult {
  readonly id: string;
  readonly number: string;
  readonly amountCents: string;
  readonly count: number;
}

/** Records one bank payment that pays back the picked approved reimbursements. */
export const payReimbursements = scoped(async function payReimbursements(
  ctx: DomainContext,
  input: PayBackInput,
  options: { readonly isSample?: boolean } = {},
): Promise<PayBackResult> {
  await requireRight(ctx, 'bill:pay');
  const ids = [...new Set(input.expenseIds)];
  if (ids.length === 0) throw invalid('Pick at least one expense to pay back.', { expenseIds: 'Pick one.' });
  if (ids.some((id) => !isUuid(id))) throw notFound('That expense');
  if (!isIsoDate(input.paidOn)) throw invalid('Pick the day you paid.', { paidOn: 'Pick a date.' });
  if (!(REIMBURSEMENT_METHODS as readonly string[]).includes(input.method))
    throw invalid('Pick how you paid.', { method: 'Pick one.' });
  if (!isUuid(input.accountId))
    throw invalid('Pick the account the money left from.', { accountId: 'Pick an account.' });
  try {
    return await db.transaction(async (tx) => {
      const account = await tx.execute<{ subtype: string; archived: boolean }>(
        sql`select subtype, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${input.accountId}::uuid`,
      );
      const row = account.rows[0];
      if (!row || row.archived || !['bank', 'card'].includes(row.subtype))
        throw invalid('Pick a bank account or company card.', { accountId: 'Pick an account.' });
      const heads = await lockExpenses(tx, ctx, ids);
      for (const head of heads.values()) {
        if (head.kind !== 'reimbursement')
          throw conflict(
            `${head.number ?? 'An expense'} was paid with a company card, so there is nothing to pay back.`,
          );
        if (head.status === 'paid') throw conflict(`${head.number ?? 'An expense'} is already paid back.`);
        if (head.status !== 'approved') throw conflict(`${head.number ?? 'An expense'} is not approved yet.`);
        if (head.spentOn > input.paidOn)
          throw invalid(
            `${head.number ?? 'An expense'} was spent on ${formatIsoDate(head.spentOn)}. Pay it back on or after that day.`,
            { paidOn: 'Too early.' },
          );
      }
      const total = reimbursementTotal([...heads.values()].map((head) => head.amountCents));
      const number = await nextNumber(tx, ctx, 'reimbursement_payment');
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.reimbursement_payments (org_id, number, paid_on, account_id, method, reference, amount_cents, memo, is_sample, created_by)
            values (${ctx.orgId}::uuid, ${number}, ${input.paidOn}::date, ${input.accountId}::uuid, ${input.method}, ${textOrNull(input.reference)?.slice(0, 100) ?? null},
                    ${total.toString()}::bigint, ${textOrNull(input.memo)?.slice(0, 1000) ?? null}, ${options.isSample ?? false}, ${actorUserId(ctx)}::uuid)
            returning id`,
      );
      const id = inserted.rows[0]!.id;
      const activityId = await logActivity(tx, ctx, {
        verb: 'reimbursement.paid',
        entityType: 'reimbursement_payment',
        entityId: id,
        after: {
          number,
          amountCents: total.toString(),
          paidOn: input.paidOn,
          expenses: [...heads.values()].map((head) => head.number),
        },
      });
      const posted = await postEntry(
        tx,
        ctx,
        reimbursementPaid({ id, date: input.paidOn, amountCents: total, bank: { id: input.accountId } }),
        { activityId, isSample: options.isSample },
      );
      await tx.execute(
        sql`update ledger.reimbursement_payments set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      for (const head of heads.values()) {
        await tx.execute(
          sql`update ledger.expenses set status = 'paid', reimbursement_payment_id = ${id}::uuid, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${head.id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'expense.paid',
          entityType: 'expense',
          entityId: head.id,
          after: { payment: number, paidOn: input.paidOn },
        });
        if (head.submittedBy && head.submittedBy !== actorUserId(ctx)) {
          await tx.execute(
            sql`insert into ledger.notifications (org_id, user_id, kind, params, url)
                values (${ctx.orgId}::uuid, ${head.submittedBy}::uuid, 'expense.paid', ${JSON.stringify({ number: head.number, paidOn: input.paidOn, amountCents: head.amountCents.toString() })}::jsonb, ${`/expenses/${encodeURIComponent(head.number ?? head.id)}`})`,
          );
        }
      }
      return { id, number, amountCents: total.toString(), count: heads.size };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Voids a payment to people recorded by mistake: the expenses it paid are owed again. */
export const voidReimbursementPayment = scoped(async function voidReimbursementPayment(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'bill:pay');
  if (!isUuid(id)) throw notFound('That payment');
  const why = reason.trim().slice(0, 500);
  if (why === '') throw invalid('Say why it is void.', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const found = await tx.execute<{
        number: string | null;
        paid_on: string;
        amount: string;
        voided: boolean;
        last_entry_id: string | null;
      }>(
        sql`select number, paid_on::text, amount_cents::text as amount, voided_at is not null as voided, last_entry_id from ledger.reimbursement_payments
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
      );
      const row = found.rows[0];
      if (!row) throw notFound('That payment');
      if (row.voided) throw conflict(`${row.number ?? 'This payment'} is already void.`);
      const paid = await tx.execute<{ id: string }>(
        sql`select id from ledger.expenses where org_id = ${ctx.orgId}::uuid and reimbursement_payment_id = ${id}::uuid`,
      );
      await lockExpenses(
        tx,
        ctx,
        paid.rows.map((expense) => expense.id),
      );
      const activityId = await logActivity(tx, ctx, {
        verb: 'reimbursement.voided',
        entityType: 'reimbursement_payment',
        entityId: id,
        before: { amountCents: row.amount },
        after: { reason: why },
      });
      if (row.last_entry_id)
        await reverseEntry(tx, ctx, row.last_entry_id, { date: row.paid_on, activityId });
      await tx.execute(
        sql`update ledger.reimbursement_payments set voided_at = now(), voided_by = ${actorUserId(ctx)}::uuid, void_reason = ${why}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await tx.execute(
        sql`update ledger.expenses set status = 'approved', reimbursement_payment_id = null, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid and reimbursement_payment_id = ${id}::uuid`,
      );
      for (const expense of paid.rows)
        await logActivity(tx, ctx, {
          verb: 'expense.payment_voided',
          entityType: 'expense',
          entityId: expense.id,
          after: { payment: row.number, reason: why },
        });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
