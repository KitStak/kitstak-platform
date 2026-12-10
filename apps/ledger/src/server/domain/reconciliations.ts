/**
 * Reconcile an account to a statement (docs/ledger/SPEC.md 4.9, 5.6): the statement's end date and
 * ending balance against two figures (see `@/lib/calc/reconcile`):
 *   - the cleared balance: the last finished reconciliation's ending balance (or the account's
 *     starting balance) plus every line of this statement dealt with;
 *   - the books: the account's book balance on the end date, less the Ledger records no bank line has
 *     cleared yet, plus bank errors marked not ours.
 * Finished only when both differences are $0.00, in the domain; the database CHECK
 * `reconciliations_finished_check` holds the cleared one. A finished reconciliation keeps the ids of
 * its lines; they cannot be undone until an admin reopens it, and only while its month is open.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { reconcile, type BooksInput, type ReconcileFigures, type ReconcileLine } from '@/lib/calc/reconcile';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents, inCentsBounds, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { bankAccountHead, type BankAccountHead } from './bank-core';
import { assertMonthOpen } from './invoice-core';
import { asDomainError } from './posting';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

type Executor = Transaction | typeof db;

async function linesThrough(
  executor: Executor,
  ctx: DomainContext,
  account: BankAccountHead,
  endDate: string,
): Promise<ReconcileLine[]> {
  const result = await executor.execute<{
    id: string;
    posted_on: string;
    amount: string;
    status: ReconcileLine['status'];
  }>(
    sql`select id, posted_on::text, amount_cents::text as amount, status from ledger.bank_lines
         where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and posted_on <= ${endDate}::date
         order by posted_on, created_at, id`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    postedOn: row.posted_on,
    amountCents: BigInt(row.amount),
    status: row.status,
  }));
}

/** Where the statement starts: the last finished reconciliation before the end date, else the account's starting balance. */
export interface StatementStart {
  readonly date: string | null;
  readonly cents: Cents;
  readonly from: 'reconciled' | 'opening';
}

async function statementStart(
  executor: Executor,
  ctx: DomainContext,
  account: BankAccountHead,
  endDate: string,
): Promise<StatementStart> {
  const found = await executor.execute<{ end_date: string; balance: string }>(
    sql`select statement_end_date::text as end_date, statement_end_balance_cents::text as balance from ledger.reconciliations
         where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'finished' and statement_end_date < ${endDate}::date
         order by statement_end_date desc limit 1`,
  );
  const last = found.rows[0];
  if (last && (!account.openingDate || last.end_date > account.openingDate))
    return { date: last.end_date, cents: BigInt(last.balance), from: 'reconciled' };
  return { date: account.openingDate, cents: account.openingBalanceCents, from: 'opening' };
}

/** One Ledger record on the account that no bank line has cleared by the end date. */
export interface UnclearedRecord {
  readonly entryId: string;
  readonly date: string;
  readonly number: string | null;
  readonly sourceType: string;
  readonly memo: string | null;
  /** In the books' direction: above 0 is money in, below 0 money out. */
  readonly amountCents: Cents;
}

/**
 * The Ledger records on this account after the starting balance date through the end date, each with
 * whether a bank line dated on or before the end date is matched to it (cleared).
 */
async function recordsThrough(
  executor: Executor,
  ctx: DomainContext,
  account: BankAccountHead,
  endDate: string,
): Promise<{ readonly bookEndCents: Cents; readonly uncleared: readonly UnclearedRecord[] }> {
  const ending = await executor.execute<{ net: string }>(
    sql`select coalesce(sum(debit_cents - credit_cents), 0)::text as net from ledger.journal_lines
         where org_id = ${ctx.orgId}::uuid and account_id = ${account.accountId}::uuid and entry_date <= ${endDate}::date`,
  );
  const rows = await executor.execute<{
    id: string;
    entry_date: string;
    number: string | null;
    source_type: string;
    memo: string | null;
    amount: string;
  }>(
    sql`with cleared as (
          select m.entity_type, m.entity_id from ledger.bank_matches m
            join ledger.bank_lines bl on bl.org_id = m.org_id and bl.id = m.bank_line_id
           where m.org_id = ${ctx.orgId}::uuid and m.removed_at is null and bl.bank_account_id = ${account.id}::uuid and bl.posted_on <= ${endDate}::date
        )
        select e.id, e.entry_date::text, e.number, e.source_type, e.memo, sum(l.debit_cents - l.credit_cents)::text as amount
          from ledger.journal_lines l join ledger.journal_entries e on e.org_id = l.org_id and e.id = l.entry_id
         where l.org_id = ${ctx.orgId}::uuid and l.account_id = ${account.accountId}::uuid and l.entry_date <= ${endDate}::date
           ${account.openingDate ? sql`and l.entry_date > ${account.openingDate}::date` : sql``}
           and not exists (select 1 from cleared c where (c.entity_type = 'journal_entry' and c.entity_id = e.id) or (c.entity_type = e.source_type and c.entity_id = e.source_id))
         group by e.id, e.entry_date, e.number, e.source_type, e.memo
        having sum(l.debit_cents - l.credit_cents) <> 0
         order by e.entry_date, e.number`,
  );
  return {
    bookEndCents: BigInt(ending.rows[0]?.net ?? '0'),
    uncleared: rows.rows.map((row) => ({
      entryId: row.id,
      date: row.entry_date,
      number: row.number,
      sourceType: row.source_type,
      memo: row.memo,
      amountCents: BigInt(row.amount),
    })),
  };
}

export type ReconcileResult = ReconcileFigures & {
  readonly start: StatementStart;
  readonly uncleared: readonly UnclearedRecord[];
};

/** The figures for one account and statement, as of now: the cleared balance and the books vs bank check. */
export const reconcileFigures = scoped(async function reconcileFigures(
  executor: Executor,
  ctx: DomainContext,
  account: BankAccountHead,
  endDate: string,
  endBalanceCents: Cents,
): Promise<ReconcileResult> {
  // One after another: inside a transaction they share one connection.
  const start = await statementStart(executor, ctx, account, endDate);
  const lines = await linesThrough(executor, ctx, account, endDate);
  const records = await recordsThrough(executor, ctx, account, endDate);
  const zero = BigInt(0);
  const sinceOpening = lines.filter((line) => !account.openingDate || line.postedOn > account.openingDate);
  const books: BooksInput = {
    bookEndCents: records.bookEndCents,
    unclearedInCents: records.uncleared.reduce(
      (sum, row) => (row.amountCents > zero ? sum + row.amountCents : sum),
      zero,
    ),
    unclearedOutCents: records.uncleared.reduce(
      (sum, row) => (row.amountCents < zero ? sum - row.amountCents : sum),
      zero,
    ),
    notOursCents: sinceOpening.reduce(
      (sum, line) => (line.status === 'not_ours' ? sum + line.amountCents : sum),
      zero,
    ),
  };
  const figures = reconcile({
    openingCents: start.cents,
    openingDate: start.date,
    endDate,
    endBalanceCents,
    lines,
    books,
  });
  return { ...figures, start, uncleared: records.uncleared };
}, 1);

/**
 * Saves the statement figures (in progress), or finishes when `finish` and the difference is
 * $0.00. Returns the figures it saved.
 */
export const saveReconciliation = scoped(async function saveReconciliation(
  ctx: DomainContext,
  input: {
    readonly bankAccountId: string;
    readonly endDate: string;
    readonly endBalanceCents: Cents;
    readonly finish: boolean;
  },
): Promise<ReconcileResult & { readonly id: string; readonly finished: boolean }> {
  await requireRight(ctx, 'bank:reconcile');
  if (!isIsoDate(input.endDate)) throw invalid('Pick the statement end date.', { endDate: 'Pick a date.' });
  if (!inCentsBounds(input.endBalanceCents))
    throw invalid('That balance is too large.', { endBalance: 'Too large.' });
  try {
    return await db.transaction(async (tx) => {
      const account = await bankAccountHead(tx, ctx, input.bankAccountId);
      await tx.execute(
        sql`select 1 from ledger.bank_accounts where org_id = ${ctx.orgId}::uuid and id = ${account.id}::uuid for update`,
      );
      if (account.openingDate && input.endDate <= account.openingDate)
        throw invalid(
          `The statement ends on or before ${formatIsoDate(account.openingDate)}, the starting balance date. Pick a later end date.`,
          { endDate: 'Too early.' },
        );
      const later = await tx.execute<{ end_date: string }>(
        sql`select statement_end_date::text as end_date from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'finished' and statement_end_date >= ${input.endDate}::date order by statement_end_date desc limit 1`,
      );
      if (later.rows[0])
        throw conflict(
          `This account is already reconciled to ${formatIsoDate(later.rows[0].end_date)}. Pick a statement that ends after it.`,
        );
      const figures = await reconcileFigures(tx, ctx, account, input.endDate, input.endBalanceCents);
      if (input.finish && !figures.canFinish) {
        if (figures.differenceCents !== BigInt(0)) {
          throw invalid(
            `The difference is ${formatCents(figures.differenceCents)}. It must be $0.00 to finish. ${figures.waiting.length > 0 ? `${figures.waiting.length} ${figures.waiting.length === 1 ? 'line' : 'lines'} through this date still wait for a match.` : 'Check the ending balance you typed.'}`,
            { endBalance: `Difference ${formatCents(figures.differenceCents)}.` },
          );
        }
        const books = figures.books!;
        throw invalid(
          `Every line is dealt with, but the books and the bank are ${formatCents(books.differenceCents < BigInt(0) ? -books.differenceCents : books.differenceCents)} apart. Ledger shows ${formatCents(books.adjustedCents)} once the records not cleared yet are taken out, and the statement says ${formatCents(input.endBalanceCents)}. Find the record that is missing or wrong in Ledger, then finish.`,
          { endBalance: `Books vs bank ${formatCents(books.differenceCents)}.` },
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
        await tx.execute(
          sql`delete from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'in_progress' and statement_end_date < ${input.endDate}::date`,
        );
      }
      await logActivity(tx, ctx, {
        verb: input.finish ? 'bank.reconciled' : 'bank.reconcile_saved',
        entityType: 'reconciliation',
        entityId: id,
        after: {
          account: account.name,
          endDate: input.endDate,
          endBalanceCents: input.endBalanceCents.toString(),
          clearedCents: figures.clearedCents.toString(),
          lines: figures.clearedLineIds.length,
        },
      });
      return { ...figures, id, finished: input.finish };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** An admin reopens the latest finished reconciliation of an account, with a reason, while its month is open. */
export const reopenReconciliation = scoped(async function reopenReconciliation(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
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
      if (newer.rows.length > 0)
        throw conflict('Only the latest finished reconciliation of an account can be reopened.');
      await assertMonthOpen(
        tx,
        ctx,
        row.end_date,
        `${formatIsoDate(row.end_date)} is in a closed month. Reopen the month first, then this reconciliation.`,
      );
      await tx.execute(
        sql`update ledger.reconciliations set status = 'in_progress', finished_by = null, finished_at = null, matched_line_ids = '{}', reopened_at = now(), reopened_by = ${actorUserId(ctx)}::uuid,
                   reopen_reason = ${why.slice(0, 500)}, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'bank.reconcile_reopened',
        entityType: 'reconciliation',
        entityId: id,
        after: { endDate: row.end_date, reason: why },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
