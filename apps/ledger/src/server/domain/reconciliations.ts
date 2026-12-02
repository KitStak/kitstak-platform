/**
 * Reconcile an account to a statement (docs/ledger/SPEC.md 4.9, 5.6): the statement's end date and
 * ending balance against the cleared balance (the starting balance plus every line dealt with
 * through the date). Finished only at a $0.00 difference, in the domain and by the database CHECK
 * `reconciliations_finished_check`. A finished reconciliation keeps the ids of its lines; they cannot
 * be undone until an admin reopens it, and only while its month is open.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { reconcile, type ReconcileFigures, type ReconcileLine } from '@/lib/calc/reconcile';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents, inCentsBounds, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { bankAccountHead, type BankAccountHead } from './bank-core';
import { assertMonthOpen } from './invoice-core';
import { asDomainError } from './posting';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

type Executor = Transaction | typeof db;

async function linesThrough(executor: Executor, ctx: DomainContext, account: BankAccountHead, endDate: string): Promise<ReconcileLine[]> {
  const result = await executor.execute<{ id: string; posted_on: string; amount: string; status: ReconcileLine['status'] }>(
    sql`select id, posted_on::text, amount_cents::text as amount, status from ledger.bank_lines
         where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and posted_on <= ${endDate}::date
         order by posted_on, created_at, id`,
  );
  return result.rows.map((row) => ({ id: row.id, postedOn: row.posted_on, amountCents: BigInt(row.amount), status: row.status }));
}

/** The figures for one account and statement, as of now. */
export const reconcileFigures = scoped(async function reconcileFigures(executor: Executor, ctx: DomainContext, account: BankAccountHead, endDate: string, endBalanceCents: Cents): Promise<ReconcileFigures> {
  return reconcile({ openingCents: account.openingBalanceCents, openingDate: account.openingDate, endDate, endBalanceCents, lines: await linesThrough(executor, ctx, account, endDate) });
}, 1);

/**
 * Saves the statement figures (in progress), or finishes when `finish` and the difference is
 * $0.00. Returns the figures it saved.
 */
export const saveReconciliation = scoped(async function saveReconciliation(
  ctx: DomainContext,
  input: { readonly bankAccountId: string; readonly endDate: string; readonly endBalanceCents: Cents; readonly finish: boolean },
): Promise<ReconcileFigures & { readonly id: string; readonly finished: boolean }> {
  await requireRight(ctx, 'bank:reconcile');
  if (!isIsoDate(input.endDate)) throw invalid('Pick the statement end date.', { endDate: 'Pick a date.' });
  if (!inCentsBounds(input.endBalanceCents)) throw invalid('That balance is too large.', { endBalance: 'Too large.' });
  try {
    return await db.transaction(async (tx) => {
      const account = await bankAccountHead(tx, ctx, input.bankAccountId);
      await tx.execute(sql`select 1 from ledger.bank_accounts where org_id = ${ctx.orgId}::uuid and id = ${account.id}::uuid for update`);
      if (account.openingDate && input.endDate <= account.openingDate) throw invalid(`The statement ends on or before ${formatIsoDate(account.openingDate)}, the starting balance date. Pick a later end date.`, { endDate: 'Too early.' });
      const later = await tx.execute<{ end_date: string }>(
        sql`select statement_end_date::text as end_date from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'finished' and statement_end_date >= ${input.endDate}::date order by statement_end_date desc limit 1`,
      );
      if (later.rows[0]) throw conflict(`This account is already reconciled to ${formatIsoDate(later.rows[0].end_date)}. Pick a statement that ends after it.`);
      const figures = await reconcileFigures(tx, ctx, account, input.endDate, input.endBalanceCents);
      if (input.finish && !figures.canFinish) {
        throw invalid(
          `The difference is ${formatCents(figures.differenceCents)}. It must be $0.00 to finish. ${figures.waiting.length > 0 ? `${figures.waiting.length} ${figures.waiting.length === 1 ? 'line' : 'lines'} through this date still wait for a match.` : 'Check the ending balance you typed.'}`,
          { endBalance: `Difference ${formatCents(figures.differenceCents)}.` },
        );
      }
      const who = actorUserId(ctx);
      const status = input.finish ? 'finished' : 'in_progress';
      const saved = await tx.execute<{ id: string }>(
        sql`insert into ledger.reconciliations (org_id, bank_account_id, statement_end_date, statement_end_balance_cents, cleared_cents, status, finished_by, finished_at, matched_line_ids)
            values (${ctx.orgId}::uuid, ${account.id}::uuid, ${input.endDate}::date, ${input.endBalanceCents.toString()}::bigint, ${figures.clearedCents.toString()}::bigint, ${status},
                    ${input.finish ? who : null}::uuid, ${input.finish ? sql`now()` : sql`null`}, ${input.finish ? `{${figures.clearedLineIds.join(',')}}` : '{}'}::uuid[])
            on conflict (org_id, bank_account_id, statement_end_date) do update set
              statement_end_balance_cents = excluded.statement_end_balance_cents, cleared_cents = excluded.cleared_cents, status = excluded.status,
              finished_by = excluded.finished_by, finished_at = excluded.finished_at, matched_line_ids = excluded.matched_line_ids, updated_at = now()
            where ledger.reconciliations.status = 'in_progress'
            returning id`,
      );
      const id = saved.rows[0]?.id;
      if (!id) throw conflict(`The reconciliation to ${formatIsoDate(input.endDate)} is already finished.`);
      if (input.finish) {
        // Any older in progress reconciliation of this account is overtaken by this one.
        await tx.execute(sql`delete from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'in_progress' and statement_end_date < ${input.endDate}::date`);
      }
      await logActivity(tx, ctx, {
        verb: input.finish ? 'bank.reconciled' : 'bank.reconcile_saved',
        entityType: 'reconciliation',
        entityId: id,
        after: { account: account.name, endDate: input.endDate, endBalanceCents: input.endBalanceCents.toString(), clearedCents: figures.clearedCents.toString(), lines: figures.clearedLineIds.length },
      });
      return { ...figures, id, finished: input.finish };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** An admin reopens the latest finished reconciliation of an account, with a reason, while its month is open. */
export const reopenReconciliation = scoped(async function reopenReconciliation(ctx: DomainContext, id: string, reason: string): Promise<void> {
  await requireRight(ctx, 'period:close');
  if (!isUuid(id)) throw notFound('That reconciliation');
  const why = textOrNull(reason);
  if (!why) throw invalid('Say why you are reopening it.', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const found = await tx.execute<{ bank_account_id: string; end_date: string; status: string }>(
        sql`select bank_account_id, statement_end_date::text as end_date, status from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
      );
      const row = found.rows[0];
      if (!row) throw notFound('That reconciliation');
      if (row.status !== 'finished') throw conflict('This reconciliation is not finished.');
      const newer = await tx.execute(
        sql`select 1 from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${row.bank_account_id}::uuid and status = 'finished' and statement_end_date > ${row.end_date}::date limit 1`,
      );
      if (newer.rows.length > 0) throw conflict('Only the latest finished reconciliation of an account can be reopened.');
      await assertMonthOpen(tx, ctx, row.end_date, `${formatIsoDate(row.end_date)} is in a closed month. Reopen the month first, then this reconciliation.`);
      await tx.execute(
        sql`update ledger.reconciliations set status = 'in_progress', finished_by = null, finished_at = null, matched_line_ids = '{}', reopened_at = now(), reopened_by = ${actorUserId(ctx)}::uuid,
                   reopen_reason = ${why.slice(0, 500)}, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await logActivity(tx, ctx, { verb: 'bank.reconcile_reopened', entityType: 'reconciliation', entityId: id, after: { endDate: row.end_date, reason: why } });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
