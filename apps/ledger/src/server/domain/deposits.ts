/**
 * Deposits (docs/ledger/SPEC.md 4.4, 5.3): payments waiting in "Payments not deposited yet" go to
 * the bank together, as one deposit, the way they show on the bank statement. Dr Bank the net;
 * Dr Bank and card fees for any fee; Cr Payments not deposited yet, the sum of the payments.
 * Bank matching matches the deposit to its bank line, or makes it from a set of payments there.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { formatIsoDate } from '@/lib/dates';
import { ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { assertMonthOpen } from './invoice-core';
import { depositMade } from './posting-rules';
import { asDomainError, postEntry } from './posting';
import { checkAccount, checkDate } from './receivable-core';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

/** The `ledger.bank_accounts` row behind a bank account of the chart, made the first time it is used. */
export const bankAccountFor = scoped(async function bankAccountFor(tx: Transaction, ctx: DomainContext, accountId: string): Promise<string> {
  await tx.execute(
    sql`insert into ledger.bank_accounts (org_id, account_id, name, kind)
        select org_id, id, name, 'bank' from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${accountId}::uuid
        on conflict (org_id, account_id) do nothing`,
  );
  const found = await tx.execute<{ id: string }>(sql`select id from ledger.bank_accounts where org_id = ${ctx.orgId}::uuid and account_id = ${accountId}::uuid`);
  const id = found.rows[0]?.id;
  if (!id) throw invalid('Pick a bank account.', { bankAccountId: 'Pick a bank account.' });
  return id;
}, 1);

export interface DepositInput {
  readonly paymentIds: readonly string[];
  readonly depositedOn: string;
  /** A bank account of the chart (subtype bank). */
  readonly bankAccountId: string;
  readonly feeCents: Cents;
  readonly feeAccountId: string | null;
  readonly memo: string | null;
}

/** Makes one deposit of several undeposited payments. Returns its id. */
export const makeDeposit = scoped(async function makeDeposit(ctx: DomainContext, input: DepositInput, options: { readonly isSample?: boolean } = {}): Promise<string> {
  await requireRight(ctx, 'payment:record');
  try {
    return await db.transaction((tx) => makeDepositInTx(tx, ctx, input, options));
  } catch (error) {
    throw asDomainError(error);
  }
});

/**
 * The deposit inside the caller's transaction (bank matching makes one when a person confirms a set
 * of payments against a bank line, `bankLineId`). The caller checks the right.
 */
export const makeDepositInTx = scoped(async function makeDepositInTx(tx: Transaction, ctx: DomainContext, input: DepositInput, options: { readonly isSample?: boolean; readonly bankLineId?: string | null } = {}): Promise<string> {
  const ids = [...new Set(input.paymentIds)].filter(isUuid);
  if (ids.length === 0) throw invalid('Pick the payments that went to the bank together.', { paymentIds: 'Pick at least one payment.' });
  if (input.feeCents < ZERO) throw invalid('A fee is zero or more.', { fee: 'Zero or more.' });
      const account = await checkAccount(tx, ctx, input.bankAccountId, { subtypes: ['bank'] }, 'bankAccountId', 'the bank account');
      const feeAccount = input.feeCents > ZERO ? await checkAccount(tx, ctx, input.feeAccountId ?? '', { types: ['expense'] }, 'feeAccountId', 'an expense account for the fee') : null;
      const rows = await tx.execute<{ id: string; number: string | null; amount: string; received_on: string; deposit_id: string | null; undeposited: boolean; kind: string }>(
        sql`select p.id, p.number, p.amount_cents::text as amount, p.received_on::text, p.deposit_id, a.system_key = 'undeposited' as undeposited, p.kind
              from ledger.payments p join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
             where p.org_id = ${ctx.orgId}::uuid and p.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
             order by p.id for update of p`,
      );
      if (rows.rows.length !== ids.length) throw invalid('One of those payments is not in this workspace anymore. Refresh and pick again.');
      for (const row of rows.rows) {
        if (row.kind !== 'received' || !row.undeposited) throw conflict(`${row.number} went straight to the bank, so it is not deposited again.`);
        if (row.deposit_id) throw conflict(`${row.number} is already on a deposit.`);
      }
      const latest = rows.rows.map((row) => row.received_on).sort().at(-1)!;
      const depositedOn = checkDate(input.depositedOn, 'depositedOn', [{ date: latest, why: `Date the deposit on or after the last payment in it, ${formatIsoDate(latest)}.` }]);
      await assertMonthOpen(tx, ctx, depositedOn);
      const total = rows.rows.reduce((sum, row) => sum + BigInt(row.amount), ZERO);
      if (input.feeCents >= total) throw invalid('The fee is more than the deposit.', { fee: 'Too much.' });
      const bankAccountId = await bankAccountFor(tx, ctx, account);
      const inserted = await tx.execute<{ id: string }>(
        sql`insert into ledger.deposits (org_id, bank_account_id, deposited_on, total_cents, fee_cents, fee_account_id, memo, bank_line_id, is_sample, created_by)
            values (${ctx.orgId}::uuid, ${bankAccountId}::uuid, ${depositedOn}::date, ${total.toString()}::bigint, ${input.feeCents.toString()}::bigint, ${feeAccount}::uuid,
                    ${textOrNull(input.memo)?.slice(0, 500) ?? null}, ${options.bankLineId ?? null}::uuid, ${options.isSample ?? false}, ${actorUserId(ctx)}::uuid)
            returning id`,
      );
      const id = inserted.rows[0]!.id;
      await tx.execute(sql`update ledger.payments set deposit_id = ${id}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and id in (${sql.join(ids.map((pid) => sql`${pid}::uuid`), sql`, `)})`);
      const activityId = await logActivity(tx, ctx, {
        verb: 'deposit.made',
        entityType: 'deposit',
        entityId: id,
        after: { totalCents: total.toString(), feeCents: input.feeCents.toString(), payments: rows.rows.map((row) => row.number) },
      });
      const posted = await postEntry(
        tx,
        ctx,
        depositMade({ id, date: depositedOn, bank: { id: account }, paymentsCents: total, fees: feeAccount ? [{ account: { id: feeAccount }, cents: input.feeCents }] : [] }),
        { activityId, isSample: options.isSample },
      );
      await tx.execute(sql`update ledger.deposits set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`);
      return id;
}, 1);
