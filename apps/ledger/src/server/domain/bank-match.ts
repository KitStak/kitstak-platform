/**
 * Matching bank lines (docs/ledger/SPEC.md 4.9): Ledger suggests and a person confirms. Nothing in
 * here confirms on its own: every write needs a signed in person (`actorKind` user), and the
 * database refuses a match row without one (KL008).
 *
 *   confirm         tie a line to records whose effect on the account adds up to it exactly, or to
 *                   a set of payments waiting to be deposited (the deposit is made in the same step;
 *                   a gap the person types becomes its fee), or to an equal and opposite line in
 *                   another account (the transfer is made in the same step);
 *   create          when nothing is behind a line: a customer payment, a vendor payment, a transfer
 *                   or other money in or out (a journal entry), made from the line and matched;
 *   not ours        a bank error, with a note;
 *   undo            a match or a "not ours", unless the line is in a finished reconciliation.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import { suggestAllocation } from '@/lib/calc/allocation';
import { MATCH_RULES, type MatchEntityType, type MatchPools } from '@/lib/calc/match';
import { addDays, formatIsoDate } from '@/lib/dates';
import { absBig, formatCents, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { accountRecords, bankAccountHead, waitingPayments, type BankAccountHead } from './bank-core';
import { billPaymentRule, recordBillPaymentInTx } from './bill-payments';
import { makeDepositInTx } from './deposits';
import { postManualEntryInTx } from './journal';
import { payableLabel, seesPayables } from './payables-view';
import { recordPaymentInTx } from './payments';
import { asDomainError } from './posting';
import { checkAccount, systemAccountId } from './receivable-core';
import { makeTransferInTx } from './transfers';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export interface LineHead {
  readonly id: string;
  readonly bankAccountId: string;
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly status: 'unmatched' | 'matched' | 'not_ours';
}

export type MatchChoice =
  | {
      readonly kind: 'records';
      readonly items: readonly {
        readonly type: Exclude<MatchEntityType, 'journal_entry'>;
        readonly id: string;
      }[];
    }
  | {
      readonly kind: 'payments';
      readonly paymentIds: readonly string[];
      readonly feeCents?: Cents;
      readonly feeAccountId?: string | null;
    }
  | { readonly kind: 'transfer_pair'; readonly otherLineId: string };

export type CreateFromLine =
  | { readonly kind: 'customer_payment'; readonly customerId: string; readonly memo?: string | null }
  | { readonly kind: 'vendor_payment'; readonly vendorId: string; readonly memo?: string | null }
  | { readonly kind: 'transfer'; readonly otherAccountId: string; readonly memo?: string | null }
  | { readonly kind: 'other'; readonly accountId: string; readonly memo?: string | null };

/** Only a signed in person confirms, creates or undoes (SPEC 4.9: never on its own). */
function requirePerson(ctx: DomainContext): string {
  const id = actorUserId(ctx);
  if (ctx.actorKind !== 'user' || !id)
    throw forbidden('A person confirms every bank match. Sign in and confirm it yourself.');
  return id;
}

async function lockLine(tx: Transaction, ctx: DomainContext, lineId: string): Promise<LineHead> {
  if (!isUuid(lineId)) throw notFound('That bank line');
  const found = await tx.execute<{
    id: string;
    bank_account_id: string;
    posted_on: string;
    amount: string;
    description: string;
    check_number: string | null;
    status: LineHead['status'];
  }>(
    sql`select id, bank_account_id, posted_on::text, amount_cents::text as amount, description, check_number, status
          from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and id = ${lineId}::uuid for update`,
  );
  const row = found.rows[0];
  if (!row) throw notFound('That bank line');
  return {
    id: row.id,
    bankAccountId: row.bank_account_id,
    postedOn: row.posted_on,
    amountCents: BigInt(row.amount),
    description: row.description,
    checkNumber: row.check_number,
    status: row.status,
  };
}

const lineWords = (line: LineHead) => `${formatIsoDate(line.postedOn)}, ${formatCents(line.amountCents)}`;

function assertOpen(line: LineHead): void {
  if (line.status === 'matched')
    throw conflict(
      `The line of ${lineWords(line)} is already matched. Refresh to see what it is matched to.`,
    );
  if (line.status === 'not_ours')
    throw conflict(`The line of ${lineWords(line)} is marked not ours. Undo that first.`);
}

/** Is the line inside a finished reconciliation? Then it is settled and cannot change. */
async function reconciledOn(tx: Transaction, ctx: DomainContext, lineId: string): Promise<string | null> {
  const found = await tx.execute<{ end_date: string }>(
    sql`select statement_end_date::text as end_date from ledger.reconciliations
         where org_id = ${ctx.orgId}::uuid and status = 'finished' and ${lineId}::uuid = any(matched_line_ids) order by statement_end_date desc limit 1`,
  );
  return found.rows[0]?.end_date ?? null;
}

async function settle(
  tx: Transaction,
  ctx: DomainContext,
  line: LineHead,
  items: readonly { readonly type: MatchEntityType; readonly id: string; readonly amountCents: Cents }[],
  who: string,
): Promise<void> {
  const total = items.reduce((sum, item) => sum + item.amountCents, ZERO);
  if (items.length === 0 || total !== line.amountCents)
    throw invalid(
      `What you picked adds up to ${formatCents(total)}, and the bank line is ${formatCents(line.amountCents)}. They must be the same to match.`,
    );
  for (const item of items) {
    await tx.execute(
      sql`insert into ledger.bank_matches (org_id, bank_line_id, entity_type, entity_id, amount_cents, confirmed_by, confirmed_at)
          values (${ctx.orgId}::uuid, ${line.id}::uuid, ${item.type}, ${item.id}::uuid, ${item.amountCents.toString()}::bigint, ${who}::uuid, now())`,
    );
  }
  await tx.execute(
    sql`update ledger.bank_lines set status = 'matched', decided_by = ${who}::uuid, decided_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${line.id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'bank.matched',
    entityType: 'bank_line',
    entityId: line.id,
    after: {
      date: line.postedOn,
      amountCents: line.amountCents.toString(),
      records: items.map((item) => ({
        type: item.type,
        id: item.id,
        amountCents: item.amountCents.toString(),
      })),
    },
  });
}

async function confirmRecords(
  tx: Transaction,
  ctx: DomainContext,
  account: BankAccountHead,
  line: LineHead,
  items: readonly { readonly type: string; readonly id: string }[],
  who: string,
): Promise<void> {
  const ids = [...new Set(items.map((item) => item.id))];
  if (ids.length === 0 || ids.length !== items.length) throw invalid('Pick what this bank line is.');
  const rows = await accountRecords(tx, ctx, account, { ids, withMatched: true });
  const payables = !rows.some((row) => row.matched) || (await seesPayables(ctx));
  const picked = items.map((item) => {
    const row = rows.find((candidate) => candidate.id === item.id && candidate.type === item.type);
    if (!row)
      throw invalid(`One of those records did not move money in or out of ${account.name}. Pick again.`);
    if (row.matched)
      throw conflict(
        `${payableLabel(payables, row.type, row.label)} is already matched to another bank line.`,
      );
    return { type: row.type, id: row.id, amountCents: row.amountCents };
  });
  await settle(tx, ctx, line, picked, who);
}

async function confirmPayments(
  tx: Transaction,
  ctx: DomainContext,
  account: BankAccountHead,
  line: LineHead,
  choice: Extract<MatchChoice, { kind: 'payments' }>,
  who: string,
): Promise<void> {
  await requireRight(ctx, 'payment:record');
  if (account.kind !== 'bank' || line.amountCents <= ZERO)
    throw invalid('Payments waiting to be deposited only go into a bank account, as money in.');
  const ids = [...new Set(choice.paymentIds)].filter(isUuid);
  if (ids.length === 0) throw invalid('Pick the payments that make up this deposit.');
  const waiting = await waitingPayments(tx, ctx, { ids });
  if (waiting.length !== ids.length)
    throw conflict('One of those payments is already deposited. Refresh and pick again.');
  const sum = waiting.reduce((total, payment) => total + payment.amountCents, ZERO);
  const fee = sum - line.amountCents;
  if (fee < ZERO)
    throw invalid(
      `Those payments add up to ${formatCents(sum)}, less than the ${formatCents(line.amountCents)} the bank got. Pick more payments.`,
    );
  const typedFee = choice.feeCents ?? ZERO;
  if (fee !== typedFee) {
    throw invalid(
      fee === ZERO
        ? 'Those payments add up to the bank line exactly, so there is no fee.'
        : `Those payments add up to ${formatCents(sum)}, ${formatCents(fee)} more than the bank got. Record the ${formatCents(fee)} as a fee to match.`,
      { fee: fee === ZERO ? 'No fee.' : `The fee is ${formatCents(fee)}.` },
    );
  }
  const feeAccountId =
    fee > ZERO
      ? choice.feeAccountId && isUuid(choice.feeAccountId)
        ? choice.feeAccountId
        : await systemAccountId(tx, ctx, 'bank_fees')
      : null;
  const latest = waiting
    .map((payment) => payment.date)
    .sort()
    .at(-1)!;
  const depositedOn = latest > line.postedOn ? latest : line.postedOn;
  const depositId = await makeDepositInTx(
    tx,
    ctx,
    {
      paymentIds: ids,
      depositedOn,
      bankAccountId: account.accountId,
      feeCents: fee,
      feeAccountId,
      memo: `From the bank line of ${formatIsoDate(line.postedOn)}: ${line.description}`.slice(0, 500),
    },
    { bankLineId: line.id },
  );
  await settle(tx, ctx, line, [{ type: 'deposit', id: depositId, amountCents: line.amountCents }], who);
}

async function confirmTransferPair(
  tx: Transaction,
  ctx: DomainContext,
  account: BankAccountHead,
  line: LineHead,
  otherLineId: string,
  who: string,
): Promise<void> {
  if (!isUuid(otherLineId) || otherLineId === line.id) throw invalid('Pick the line in the other account.');
  const other = await lockLine(tx, ctx, otherLineId);
  assertOpen(other);
  if (other.bankAccountId === line.bankAccountId)
    throw invalid('A transfer is between two different accounts.');
  if (other.amountCents !== -line.amountCents)
    throw invalid(
      `The other line is ${formatCents(other.amountCents)}. A transfer needs the same amount the other way.`,
    );
  const otherAccount = await bankAccountHead(tx, ctx, other.bankAccountId);
  const out = line.amountCents < ZERO ? { line, account } : { line: other, account: otherAccount };
  const inn = line.amountCents < ZERO ? { line: other, account: otherAccount } : { line, account };
  const made = await makeTransferInTx(tx, ctx, {
    fromAccountId: out.account.accountId,
    toAccountId: inn.account.accountId,
    transferredOn: out.line.postedOn,
    amountCents: absBig(line.amountCents),
    memo: `From the bank: ${out.line.description}`.slice(0, 500),
  });
  await settle(tx, ctx, line, [{ type: 'transfer', id: made.id, amountCents: line.amountCents }], who);
  await settle(tx, ctx, other, [{ type: 'transfer', id: made.id, amountCents: other.amountCents }], who);
}

/** Confirms a match a person picked (a suggestion, or their own pick from "Pick another"). */
export const confirmMatch = scoped(async function confirmMatch(
  ctx: DomainContext,
  lineId: string,
  choice: MatchChoice,
): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  const who = requirePerson(ctx);
  try {
    await db.transaction(async (tx) => {
      const line = await lockLine(tx, ctx, lineId);
      assertOpen(line);
      const account = await bankAccountHead(tx, ctx, line.bankAccountId);
      if (choice.kind === 'records') await confirmRecords(tx, ctx, account, line, choice.items, who);
      else if (choice.kind === 'payments') await confirmPayments(tx, ctx, account, line, choice, who);
      else await confirmTransferPair(tx, ctx, account, line, choice.otherLineId, who);
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Makes the record a line stands for, from the line, and matches it in the same step. */
export const createFromLine = scoped(async function createFromLine(
  ctx: DomainContext,
  lineId: string,
  input: CreateFromLine,
): Promise<{ readonly label: string }> {
  await requireRight(ctx, 'bank:reconcile');
  const who = requirePerson(ctx);
  if (input.kind === 'customer_payment') await requireRight(ctx, 'payment:record');
  if (input.kind === 'vendor_payment') await requireRight(ctx, 'bill:pay');
  if (input.kind === 'other') await requireRight(ctx, 'journal:post');
  const rule = input.kind === 'vendor_payment' ? await billPaymentRule(ctx) : null;
  try {
    return await db.transaction(async (tx) => {
      const line = await lockLine(tx, ctx, lineId);
      assertOpen(line);
      const account = await bankAccountHead(tx, ctx, line.bankAccountId);
      const amount = absBig(line.amountCents);
      const memo = textOrNull(input.memo) ?? line.description;
      if (input.kind === 'customer_payment') {
        if (line.amountCents <= ZERO || account.kind !== 'bank')
          throw invalid('A customer payment is money into a bank account.');
        if (!isUuid(input.customerId))
          throw invalid('Pick the customer who paid.', { customerId: 'Pick a customer.' });
        const open = await tx.execute<{
          id: string;
          number: string;
          due_date: string | null;
          balance: string;
          disputed: string;
        }>(
          sql`select i.id, i.number, i.due_date::text, i.balance_cents::text as balance,
                     least(i.balance_cents, coalesce((select sum(d.amount_cents) from ledger.disputes d where d.org_id = i.org_id and d.invoice_id = i.id and d.status = 'open'), 0))::text as disputed
                from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.customer_id = ${input.customerId}::uuid and i.kind = 'invoice'
                 and i.status in ('sent', 'partially_paid') and i.deleted_at is null and i.issue_date <= ${line.postedOn}::date`,
        );
        const split = suggestAllocation(
          amount,
          open.rows.map((row) => ({
            id: row.id,
            number: row.number,
            dueDate: row.due_date,
            balanceCents: BigInt(row.balance),
            disputedCents: BigInt(row.disputed),
          })),
        );
        const made = await recordPaymentInTx(tx, ctx, {
          customerId: input.customerId,
          receivedOn: line.postedOn,
          method: line.checkNumber ? 'check' : 'ach',
          reference: line.checkNumber ?? null,
          amountCents: amount,
          depositToAccountId: account.accountId,
          memo,
          applications: split.applications,
        });
        await settle(tx, ctx, line, [{ type: 'payment', id: made.id, amountCents: line.amountCents }], who);
        return {
          label: `${made.number} recorded${split.unappliedCents > ZERO ? `, ${formatCents(split.unappliedCents)} kept as their credit` : ''}`,
        };
      }
      if (input.kind === 'vendor_payment') {
        if (line.amountCents >= ZERO) throw invalid('A vendor payment is money out.');
        if (!isUuid(input.vendorId))
          throw invalid('Pick the vendor you paid.', { vendorId: 'Pick a vendor.' });
        const open = await tx.execute<{ id: string; balance: string }>(
          sql`select b.id, b.balance_cents::text as balance from ledger.bills b
               where b.org_id = ${ctx.orgId}::uuid and b.vendor_id = ${input.vendorId}::uuid and b.kind = 'bill' and b.status in ('approved', 'scheduled')
                 and b.balance_cents > 0 and b.bill_date <= ${line.postedOn}::date
               order by b.due_date nulls last, b.bill_date, b.number`,
        );
        let left = amount;
        const applications: { billId: string; amountCents: Cents }[] = [];
        for (const bill of open.rows) {
          if (left === ZERO) break;
          const take = BigInt(bill.balance) < left ? BigInt(bill.balance) : left;
          applications.push({ billId: bill.id, amountCents: take });
          left -= take;
        }
        if (left > ZERO) {
          const owed = amount - left;
          throw invalid(
            owed === ZERO
              ? 'This vendor has no approved bills to pay. Enter and approve the bill first, or record it as other money out.'
              : `This vendor has ${formatCents(owed)} of approved bills, less than ${formatCents(amount)}. Enter the missing bill first, or record it as other money out.`,
          );
        }
        const made = await recordBillPaymentInTx(
          tx,
          ctx,
          {
            vendorId: input.vendorId,
            paidOn: line.postedOn,
            accountId: account.accountId,
            method: account.kind === 'card' ? 'card' : line.checkNumber ? 'check' : 'ach',
            reference: line.checkNumber ?? null,
            memo,
            applications,
          },
          rule!,
        );
        await settle(
          tx,
          ctx,
          line,
          [{ type: 'bill_payment', id: made.id, amountCents: line.amountCents }],
          who,
        );
        return { label: `${made.number} recorded` };
      }
      if (input.kind === 'transfer') {
        const other = await checkAccount(
          tx,
          ctx,
          input.otherAccountId,
          { subtypes: ['bank', 'card'] },
          'otherAccountId',
          'the other account',
        );
        if (other === account.accountId)
          throw invalid('Pick the other account the money moved to or from.', {
            otherAccountId: 'Pick another account.',
          });
        const made = await makeTransferInTx(tx, ctx, {
          fromAccountId: line.amountCents < ZERO ? account.accountId : other,
          toAccountId: line.amountCents < ZERO ? other : account.accountId,
          transferredOn: line.postedOn,
          amountCents: amount,
          memo,
        });
        await settle(tx, ctx, line, [{ type: 'transfer', id: made.id, amountCents: line.amountCents }], who);
        return { label: `Transfer recorded as ${made.entryNumber}` };
      }
      const target = await checkAccount(tx, ctx, input.accountId, {}, 'accountId', 'what the money was for');
      if (target === account.accountId)
        throw invalid('Pick another account than this one.', { accountId: 'Pick another account.' });
      const made = await postManualEntryInTx(tx, ctx, {
        date: line.postedOn,
        memo: memo.slice(0, 500),
        lines:
          line.amountCents > ZERO
            ? [
                { accountId: account.accountId, debitCents: amount, creditCents: ZERO, memo: null },
                { accountId: target, debitCents: ZERO, creditCents: amount, memo: null },
              ]
            : [
                { accountId: target, debitCents: amount, creditCents: ZERO, memo: null },
                { accountId: account.accountId, debitCents: ZERO, creditCents: amount, memo: null },
              ],
      });
      await settle(
        tx,
        ctx,
        line,
        [{ type: 'journal_entry', id: made.id, amountCents: line.amountCents }],
        who,
      );
      return { label: `Entry ${made.number} recorded` };
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** A bank error or a line that is not this business's money: it needs a note (SPEC 4.9). */
export const markNotOurs = scoped(async function markNotOurs(
  ctx: DomainContext,
  lineId: string,
  note: string,
): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  const who = requirePerson(ctx);
  const why = textOrNull(note);
  if (!why)
    throw invalid('Say why this line is not yours, for example "Bank error, reversed on the 14th".', {
      note: 'Needed.',
    });
  try {
    await db.transaction(async (tx) => {
      const line = await lockLine(tx, ctx, lineId);
      assertOpen(line);
      await tx.execute(
        sql`update ledger.bank_lines set status = 'not_ours', note = ${why.slice(0, 500)}, decided_by = ${who}::uuid, decided_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${line.id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'bank.not_ours',
        entityType: 'bank_line',
        entityId: line.id,
        after: { date: line.postedOn, amountCents: line.amountCents.toString(), note: why },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * Undoes a match or a "not ours". What was made from the line (a deposit, a payment, a transfer, an
 * entry) stays: it is real; it simply waits to be matched again. A line in a finished
 * reconciliation is settled; an admin reopens the reconciliation first.
 */
export const undoLine = scoped(async function undoLine(ctx: DomainContext, lineId: string): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  const who = requirePerson(ctx);
  try {
    await db.transaction(async (tx) => {
      const line = await lockLine(tx, ctx, lineId);
      if (line.status === 'unmatched') throw conflict('This line is not matched yet.');
      const reconciled = await reconciledOn(tx, ctx, line.id);
      if (reconciled)
        throw conflict(
          `This line is in the reconciliation to ${formatIsoDate(reconciled)}. Ask an admin to reopen it first.`,
        );
      if (line.status === 'matched') {
        const removed = await tx.execute<{ entity_type: string; entity_id: string; amount: string }>(
          sql`update ledger.bank_matches set removed_at = now(), removed_by = ${who}::uuid, updated_at = now()
               where org_id = ${ctx.orgId}::uuid and bank_line_id = ${line.id}::uuid and removed_at is null
               returning entity_type, entity_id, amount_cents::text as amount`,
        );
        await tx.execute(
          sql`update ledger.bank_lines set status = 'unmatched', decided_by = null, decided_at = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${line.id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'bank.unmatched',
          entityType: 'bank_line',
          entityId: line.id,
          before: {
            records: removed.rows.map((row) => ({
              type: row.entity_type,
              id: row.entity_id,
              amountCents: row.amount,
            })),
          },
        });
      } else {
        await tx.execute(
          sql`update ledger.bank_lines set status = 'unmatched', note = null, decided_by = null, decided_at = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${line.id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'bank.not_ours_undone',
          entityType: 'bank_line',
          entityId: line.id,
          before: { date: line.postedOn, amountCents: line.amountCents.toString() },
        });
      }
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** What the suggestions for lines dated `from` to `to` in one account choose from (SPEC 4.9 windows, with a margin). */
export const matchPools = scoped(async function matchPools(
  ctx: DomainContext,
  account: BankAccountHead,
  from: string,
  to: string,
  options: { readonly wide?: boolean } = {},
): Promise<MatchPools> {
  const margin = options.wide ? 30 : MATCH_RULES.daysBefore;
  const start = addDays(from, -margin);
  const end = addDays(to, options.wide ? 30 : MATCH_RULES.daysBefore);
  const [records, waiting, others] = await Promise.all([
    accountRecords(db, ctx, account, { from: start, to: end }),
    account.kind === 'bank' ? waitingPayments(db, ctx, { from: start, to: end }) : Promise.resolve([]),
    db.execute<{
      id: string;
      bank_account_id: string;
      name: string;
      posted_on: string;
      amount: string;
      description: string;
    }>(
      sql`select l.id, l.bank_account_id, a.name, l.posted_on::text, l.amount_cents::text as amount, l.description
            from ledger.bank_lines l join ledger.bank_accounts b on b.org_id = l.org_id and b.id = l.bank_account_id join ledger.accounts a on a.org_id = b.org_id and a.id = b.account_id
           where l.org_id = ${ctx.orgId}::uuid and l.bank_account_id <> ${account.id}::uuid and l.status = 'unmatched'
             and l.posted_on between ${addDays(from, -MATCH_RULES.daysEitherSide)}::date and ${addDays(to, MATCH_RULES.daysEitherSide)}::date`,
    ),
  ]);
  return {
    records,
    waiting,
    otherLines: others.rows.map((row) => ({
      id: row.id,
      bankAccountId: row.bank_account_id,
      accountName: row.name,
      postedOn: row.posted_on,
      amountCents: BigInt(row.amount),
      description: row.description,
    })),
  };
});
