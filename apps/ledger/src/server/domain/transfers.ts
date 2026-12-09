/**
 * Transfers between your own bank and card accounts (docs/ledger/SPEC.md 4.4 "Transfer (including
 * paying the card)", 5.6): Dr the account the money went to; Cr the account it left. Ledger records
 * them; it does not move money. A transfer matched to a bank line cannot be voided until the match
 * is undone; a void reverses its entry on its own date.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { inCentsBounds, ZERO, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { assertMonthOpen } from './invoice-core';
import { transferMade } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { checkAccount, checkDate } from './receivable-core';
import { actorUserId, isUuid, textOrNull, type DomainContext } from './_shared';

export interface TransferInput {
  /** Chart accounts, each a bank or card account. */
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly transferredOn: string;
  readonly amountCents: Cents;
  readonly memo: string | null;
}

/** Records a transfer inside the caller's transaction. The caller checks the right. */
export const makeTransferInTx = scoped(async function makeTransferInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: TransferInput,
  options: { readonly isSample?: boolean } = {},
): Promise<{ readonly id: string; readonly entryNumber: string }> {
  if (input.amountCents <= ZERO || !inCentsBounds(input.amountCents))
    throw invalid('Type the amount that moved, above zero.', { amount: 'Above zero.' });
  const date = checkDate(input.transferredOn, 'transferredOn');
  const from = await checkAccount(
    tx,
    ctx,
    input.fromAccountId,
    { subtypes: ['bank', 'card'] },
    'fromAccountId',
    'the account the money left',
  );
  const to = await checkAccount(
    tx,
    ctx,
    input.toAccountId,
    { subtypes: ['bank', 'card'] },
    'toAccountId',
    'the account the money went to',
  );
  if (from === to) throw invalid('Pick two different accounts.', { toAccountId: 'Pick another account.' });
  await assertMonthOpen(tx, ctx, date);
  const made = await tx.execute<{ id: string }>(
    sql`insert into ledger.transfers (org_id, from_account_id, to_account_id, transferred_on, amount_cents, memo, is_sample, created_by)
        values (${ctx.orgId}::uuid, ${from}::uuid, ${to}::uuid, ${date}::date, ${input.amountCents.toString()}::bigint, ${textOrNull(input.memo)?.slice(0, 500) ?? null}, ${options.isSample ?? false}, ${actorUserId(ctx)}::uuid)
        returning id`,
  );
  const id = made.rows[0]!.id;
  const activityId = await logActivity(tx, ctx, {
    verb: 'transfer.made',
    entityType: 'transfer',
    entityId: id,
    after: { amountCents: input.amountCents.toString(), date },
  });
  const posted = await postEntry(
    tx,
    ctx,
    transferMade({ id, date, from: { id: from }, to: { id: to }, amountCents: input.amountCents }),
    { activityId, isSample: options.isSample },
  );
  await tx.execute(
    sql`update ledger.transfers set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  return { id, entryNumber: posted.number };
}, 1);

/** Records a transfer between two of your accounts. */
export const recordTransfer = scoped(async function recordTransfer(
  ctx: DomainContext,
  input: TransferInput,
): Promise<{ readonly id: string; readonly entryNumber: string }> {
  await requireRight(ctx, 'bank:reconcile');
  try {
    return await db.transaction((tx) => makeTransferInTx(tx, ctx, input));
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Voids a transfer entered by mistake: its entry is reversed on its own date. */
export const voidTransfer = scoped(async function voidTransfer(
  ctx: DomainContext,
  id: string,
  reason: string,
): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  if (!isUuid(id)) throw notFound('That transfer');
  const why = textOrNull(reason);
  if (!why) throw invalid('Say why it is void.', { reason: 'Needed.' });
  try {
    await db.transaction(async (tx) => {
      const found = await tx.execute<{
        transferred_on: string;
        voided: boolean;
        last_entry_id: string | null;
      }>(
        sql`select transferred_on::text, voided_at is not null as voided, last_entry_id from ledger.transfers where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
      );
      const row = found.rows[0];
      if (!row) throw notFound('That transfer');
      if (row.voided) throw conflict('This transfer is already void.');
      const matched = await tx.execute(
        sql`select 1 from ledger.bank_matches where org_id = ${ctx.orgId}::uuid and entity_type = 'transfer' and entity_id = ${id}::uuid and removed_at is null limit 1`,
      );
      if (matched.rows.length > 0)
        throw conflict('This transfer is matched to a bank line. Undo the match on Bank first.');
      await assertMonthOpen(tx, ctx, row.transferred_on);
      const activityId = await logActivity(tx, ctx, {
        verb: 'transfer.voided',
        entityType: 'transfer',
        entityId: id,
        after: { reason: why },
      });
      if (row.last_entry_id)
        await reverseEntry(tx, ctx, row.last_entry_id, { activityId, date: row.transferred_on });
      await tx.execute(
        sql`update ledger.transfers set voided_at = now(), voided_by = ${actorUserId(ctx)}::uuid, void_reason = ${why.slice(0, 500)}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
      );
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
