/**
 * What happens to an expense after it is sent (docs/ledger/SPEC.md 3.3, 4.4, 4.8):
 *
 *   approve   posts it on the day it was spent. A card expense: Dr each line's category; Cr the card
 *             or the bank (`expensePosted`, done). A reimbursement: Dr each line's category; Cr Owed to
 *             people (`reimbursementApproved`); it then waits to be paid back (reimbursements.ts).
 *             Needs `expense:approve`; an approver without `ap:read` acts only on the expenses sent to
 *             them; nobody approves their own when the separate approval rule applies.
 *   reject    sends it back to the person with a note; they fix it and send it again. Nothing posts.
 *   void      an approved expense not paid back yet, in an open month: the reversing entry on its date.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { expenseApproveRefusal, OWN_EXPENSE_WORDS } from '@/lib/calc/expenses';
import { ZERO } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import {
  canSeeExpense,
  expenseApproverCount,
  expenseReachOf,
  expenseSettings,
  lockExpense,
  type ExpenseHead,
} from './expense-core';
import { assertMonthOpen } from './invoice-core';
import { expensePosted, reimbursementApproved } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { actorUserId, type DomainContext } from './_shared';

const label = (head: Pick<ExpenseHead, 'number'>): string => head.number ?? 'This expense';
const expenseUrl = (head: Pick<ExpenseHead, 'number' | 'id'>) =>
  `/expenses/${encodeURIComponent(head.number ?? head.id)}`;

async function notify(
  tx: Transaction,
  ctx: DomainContext,
  userId: string | null,
  kind: string,
  params: Record<string, unknown>,
  url: string,
): Promise<void> {
  if (!userId || userId === actorUserId(ctx)) return;
  await tx.execute(
    sql`insert into ledger.notifications (org_id, user_id, kind, params, url) values (${ctx.orgId}::uuid, ${userId}::uuid, ${kind}, ${JSON.stringify(params)}::jsonb, ${url})`,
  );
}

/** An approver without `ap:read` acts only on what was sent to them; anything else looks like it is not there. */
async function assertCanAct(ctx: DomainContext, head: ExpenseHead): Promise<void> {
  const access = await requireRight(ctx, 'expense:approve');
  const reach = expenseReachOf(access);
  if (!canSeeExpense(reach, head, actorUserId(ctx))) throw notFound('That expense');
  if (reach !== 'all' && head.approverId !== actorUserId(ctx))
    throw forbidden('This expense was sent to someone else to approve.');
}

/** Posts a submitted expense, inside the caller's transaction. */
export const approveExpenseInTx = scoped(async function approveExpenseInTx(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly entryNumber: string }> {
  const head = await lockExpense(tx, ctx, id);
  await assertCanAct(ctx, head);
  if (head.status !== 'submitted')
    throw conflict(
      head.status === 'approved' || head.status === 'paid'
        ? `${label(head)} is already approved.`
        : `${label(head)} is not waiting for approval.`,
    );
  if (head.amountCents <= ZERO) throw invalid('An expense needs an amount above zero to be approved.');
  const settings = await expenseSettings(tx, ctx);
  const refusal = expenseApproveRefusal(
    {
      separateApproval: settings.separateApproval,
      approverCount: await expenseApproverCount(ctx),
      submittedBy: head.submittedBy,
    },
    ctx.userId,
  );
  if (refusal) throw forbidden(OWN_EXPENSE_WORDS);
  await assertMonthOpen(tx, ctx, head.spentOn);
  const lines = await tx.execute<{
    account_id: string;
    amount: string;
    customer_id: string | null;
    pulse_job_id: string | null;
  }>(
    sql`select account_id, amount_cents::text as amount, customer_id, pulse_job_id from ledger.expense_lines where org_id = ${ctx.orgId}::uuid and expense_id = ${id}::uuid order by position`,
  );
  const costLines = lines.rows.map((row) => ({
    accountId: row.account_id,
    amountCents: BigInt(row.amount),
    customerId: row.customer_id,
    pulseJobId: row.pulse_job_id,
  }));
  const activityId = await logActivity(tx, ctx, {
    verb: 'expense.approved',
    entityType: 'expense',
    entityId: id,
    after: { number: head.number, amountCents: head.amountCents.toString(), spentOn: head.spentOn },
  });
  const entry =
    head.kind === 'card'
      ? expensePosted({ id, date: head.spentOn, paidFrom: { id: head.paidFromAccountId! }, lines: costLines })
      : reimbursementApproved({ id, date: head.spentOn, lines: costLines });
  const posted = await postEntry(tx, ctx, entry, { activityId, isSample: options.isSample });
  await tx.execute(
    sql`update ledger.expenses set status = 'approved', approved_at = now(), approved_by = ${actorUserId(ctx)}::uuid,
               last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq}, version = version + 1, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  await notify(
    tx,
    ctx,
    head.submittedBy,
    'expense.approved',
    { number: head.number, by: ctx.userName, kind: head.kind, amountCents: head.amountCents.toString() },
    expenseUrl(head),
  );
  return { entryNumber: posted.number };
}, 1);

/** Approves a submitted expense (posts it on the day it was spent). */
export const approveExpense = scoped(async function approveExpense(
  ctx: DomainContext,
  id: string,
): Promise<{ readonly entryNumber: string }> {
  await requireRight(ctx, 'expense:approve');
  try {
    return await db.transaction((tx) => approveExpenseInTx(tx, ctx, id));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Sends a submitted expense back to the person with a note. */
export const rejectExpense = scoped(async function rejectExpense(
  ctx: DomainContext,
  id: string,
  note: string,
): Promise<void> {
  await requireRight(ctx, 'expense:approve');
  const text = note.trim().slice(0, 1000);
  if (text === '') throw invalid('Say what needs to change, so they can fix it.', { note: 'Needed.' });
  await db.transaction(async (tx) => {
    const head = await lockExpense(tx, ctx, id);
    await assertCanAct(ctx, head);
    if (head.status !== 'submitted') throw conflict(`${label(head)} is not waiting for approval.`);
    await tx.execute(
      sql`update ledger.expenses set status = 'rejected', rejected_note = ${text}, rejected_at = now(), rejected_by = ${actorUserId(ctx)}::uuid, version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'expense.rejected',
      entityType: 'expense',
      entityId: id,
      after: { note: text },
    });
    await notify(
      tx,
      ctx,
      head.submittedBy,
      'expense.rejected',
      { number: head.number, by: ctx.userName },
      expenseUrl(head),
    );
  });
});

/** Voids an approved expense that was not paid back, in an open month (a mistake). */
export const voidExpense = scoped(async function voidExpense(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  const why = reason.trim().slice(0, 500);
  if (why === '') throw invalid('Say why it is void.', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const head = await lockExpense(tx, ctx, id);
      if (head.status === 'paid') throw conflict(`${label(head)} was paid back. Void that payment first.`);
      if (head.status === 'void') throw conflict(`${label(head)} is already void.`);
      if (head.status !== 'approved')
        throw conflict(
          `${label(head)} is not approved, so there is nothing to void. The person can delete it.`,
        );
      await assertMonthOpen(tx, ctx, head.spentOn);
      const activityId = await logActivity(tx, ctx, {
        verb: 'expense.voided',
        entityType: 'expense',
        entityId: id,
        before: { status: head.status },
        after: { reason: why },
      });
      if (head.lastEntryId) await reverseEntry(tx, ctx, head.lastEntryId, { date: head.spentOn, activityId });
      await tx.execute(
        sql`update ledger.expenses set status = 'void', voided_at = now(), voided_by = ${actorUserId(ctx)}::uuid, void_reason = ${why}, version = version + 1, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await notify(
        tx,
        ctx,
        head.submittedBy,
        'expense.voided',
        { number: head.number, by: ctx.userName },
        expenseUrl(head),
      );
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
