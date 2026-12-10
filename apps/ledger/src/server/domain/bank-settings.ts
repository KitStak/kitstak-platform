/**
 * Bank and card accounts and bank rules (docs/ledger/SPEC.md 4.9, 5.6).
 *
 *   add an account     a new bank or card account in the chart (1001, 1002... or 2101...), with its
 *                      `ledger.bank_accounts` row; `settings:manage`.
 *   account details    the last 4 digits and the statement balance on the day before the first
 *                      statement you bring in, which a reconciliation starts from; `bank:reconcile`.
 *   rules              "the description contains X" prefills Create from this line with an account,
 *                      a vendor and a memo. A rule never matches or creates anything by itself.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import { inCentsBounds, type Cents } from '@/lib/money';
import { requireRight } from './access';
import { logActivity } from './activity';
import { bankAccountHead, ensureBankAccounts } from './bank-core';
import { insertAccount } from './chart';
import { asDomainError } from './posting';
import { isUuid, textOrNull, type DomainContext } from './_shared';

/** Adds a bank or card account to the chart. Returns its `ledger.bank_accounts` id. */
export const addBankAccount = scoped(async function addBankAccount(
  ctx: DomainContext,
  input: { readonly name: string; readonly kind: 'bank' | 'card'; readonly last4: string | null },
): Promise<string> {
  await requireRight(ctx, 'settings:manage');
  const name = textOrNull(input.name);
  if (!name) throw invalid('Give the account a name, like "Operating checking".', { name: 'Needed.' });
  const last4 = textOrNull(input.last4);
  if (last4 && !/^\d{4}$/.test(last4))
    throw invalid('The last 4 digits are 4 numbers.', { last4: 'Four numbers.' });
  try {
    return await db.transaction(async (tx) => {
      const base = input.kind === 'bank' ? 1000 : 2100;
      const used = await tx.execute<{ number: string }>(
        sql`select number from ledger.accounts where org_id = ${ctx.orgId}::uuid`,
      );
      const taken = new Set(used.rows.map((row) => row.number));
      let next = base + 1;
      while (taken.has(String(next)) && next < base + 49) next += 1;
      if (taken.has(String(next)))
        throw conflict(
          'There is no free account number left near this one. Add it in Settings, Chart of accounts.',
        );
      const accountId = await insertAccount(tx, ctx, {
        number: String(next),
        name: name.slice(0, 120),
        type: input.kind === 'bank' ? 'asset' : 'liability',
        subtype: input.kind,
        parentId: null,
        description: input.kind === 'bank' ? 'A bank account.' : 'A company card.',
        pulseCostCategory: null,
      });
      await ensureBankAccounts(tx, ctx);
      const made = await tx.execute<{ id: string }>(
        sql`update ledger.bank_accounts set last4 = ${last4}, kind = ${input.kind}, updated_at = now() where org_id = ${ctx.orgId}::uuid and account_id = ${accountId}::uuid returning id`,
      );
      return made.rows[0]!.id;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** The last 4 digits and the starting statement balance of one account. */
export const saveBankAccountDetails = scoped(async function saveBankAccountDetails(
  ctx: DomainContext,
  id: string,
  input: {
    readonly last4: string | null;
    readonly openingBalanceCents: Cents;
    readonly openingDate: string | null;
  },
): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  const last4 = textOrNull(input.last4);
  if (last4 && !/^\d{4}$/.test(last4))
    throw invalid('The last 4 digits are 4 numbers.', { last4: 'Four numbers.' });
  if (input.openingDate !== null && !isIsoDate(input.openingDate))
    throw invalid('Pick the date of the starting balance.', { openingDate: 'Pick a date.' });
  if (!inCentsBounds(input.openingBalanceCents))
    throw invalid('That balance is too large.', { openingBalance: 'Too large.' });
  try {
    await db.transaction(async (tx) => {
      const account = await bankAccountHead(tx, ctx, id);
      const finished = await tx.execute(
        sql`select 1 from ledger.reconciliations where org_id = ${ctx.orgId}::uuid and bank_account_id = ${account.id}::uuid and status = 'finished' limit 1`,
      );
      const changesStart =
        account.openingBalanceCents !== input.openingBalanceCents ||
        account.openingDate !== input.openingDate;
      if (changesStart && finished.rows.length > 0)
        throw conflict(
          'This account has a finished reconciliation, so its starting balance stays. Ask an admin to reopen the reconciliation first.',
        );
      await tx.execute(
        sql`update ledger.bank_accounts set last4 = ${last4}, opening_balance_cents = ${input.openingBalanceCents.toString()}::bigint, opening_date = ${input.openingDate}::date, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${account.id}::uuid`,
      );
      await logActivity(tx, ctx, {
        verb: 'bank.account_saved',
        entityType: 'bank_account',
        entityId: account.id,
        before: {
          last4: account.last4,
          openingBalanceCents: account.openingBalanceCents.toString(),
          openingDate: account.openingDate,
        },
        after: {
          last4,
          openingBalanceCents: input.openingBalanceCents.toString(),
          openingDate: input.openingDate,
        },
      });
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

export interface BankRuleInput {
  /** Null: every bank and card account. */
  readonly bankAccountId: string | null;
  readonly contains: string;
  readonly accountId: string | null;
  readonly vendorId: string | null;
  readonly memo: string | null;
  readonly active: boolean;
}

/** Adds a rule (no id) or changes one. Returns its id. */
export const saveBankRule = scoped(async function saveBankRule(
  ctx: DomainContext,
  id: string | null,
  input: BankRuleInput,
): Promise<string> {
  await requireRight(ctx, 'bank:reconcile');
  const contains = textOrNull(input.contains);
  if (!contains || contains.length < 3)
    throw invalid('Type at least 3 letters the bank writes, like "SERVICE FEE".', {
      contains: 'At least 3 letters.',
    });
  if (!input.accountId && !input.vendorId)
    throw invalid('Pick an account or a vendor for the rule to fill in.', { accountId: 'Pick one.' });
  if (input.accountId && !isUuid(input.accountId))
    throw invalid('Pick an account.', { accountId: 'Pick one.' });
  if (input.vendorId && !isUuid(input.vendorId)) throw invalid('Pick a vendor.', { vendorId: 'Pick one.' });
  try {
    return await db.transaction(async (tx) => {
      if (input.bankAccountId) await bankAccountHead(tx, ctx, input.bankAccountId);
      if (input.accountId) {
        const found = await tx.execute(
          sql`select 1 from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${input.accountId}::uuid and archived_at is null`,
        );
        if (found.rows.length === 0) throw invalid('Pick an account.', { accountId: 'Pick one.' });
      }
      if (id) {
        if (!isUuid(id)) throw notFound('That rule');
        const updated = await tx.execute(
          sql`update ledger.bank_rules set bank_account_id = ${input.bankAccountId}::uuid, contains = ${contains.slice(0, 120)}, account_id = ${input.accountId}::uuid, vendor_id = ${input.vendorId}::uuid,
                     memo = ${textOrNull(input.memo)?.slice(0, 500) ?? null}, active = ${input.active}, updated_at = now()
               where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid returning id`,
        );
        if (updated.rows.length === 0) throw notFound('That rule');
        await logActivity(tx, ctx, {
          verb: 'bank.rule_saved',
          entityType: 'bank_rule',
          entityId: id,
          after: { contains, active: input.active },
        });
        return id;
      }
      const made = await tx.execute<{ id: string }>(
        sql`insert into ledger.bank_rules (org_id, bank_account_id, contains, account_id, vendor_id, memo, position, active)
            values (${ctx.orgId}::uuid, ${input.bankAccountId}::uuid, ${contains.slice(0, 120)}, ${input.accountId}::uuid, ${input.vendorId}::uuid, ${textOrNull(input.memo)?.slice(0, 500) ?? null},
                    coalesce((select max(position) + 1 from ledger.bank_rules where org_id = ${ctx.orgId}::uuid), 0), ${input.active})
            returning id`,
      );
      const newId = made.rows[0]!.id;
      await logActivity(tx, ctx, {
        verb: 'bank.rule_added',
        entityType: 'bank_rule',
        entityId: newId,
        after: { contains },
      });
      return newId;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

export const deleteBankRule = scoped(async function deleteBankRule(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'bank:reconcile');
  if (!isUuid(id)) throw notFound('That rule');
  await db.transaction(async (tx) => {
    const removed = await tx.execute<{ contains: string }>(
      sql`delete from ledger.bank_rules where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid returning contains`,
    );
    if (removed.rows.length === 0) throw notFound('That rule');
    await logActivity(tx, ctx, {
      verb: 'bank.rule_removed',
      entityType: 'bank_rule',
      entityId: id,
      before: { contains: removed.rows[0]!.contains },
    });
  });
});
