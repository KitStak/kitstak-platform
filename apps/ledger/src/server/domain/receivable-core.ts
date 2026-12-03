/**
 * Shared steps of collections (docs/ledger/SPEC.md 4.6): the stored amounts of an invoice, a credit
 * note or a payment, refreshed from the rows behind them in the write transaction, so a stored
 * balance always equals its applications, credits, write offs and refunds (property 3 of SPEC 14).
 * Every step runs inside the caller's transaction; rights are the caller's job.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import { logActivity } from './activity';
import { lockInvoice, type InvoiceHead } from './invoice-core';
import { isUuid, type DomainContext } from './_shared';

/**
 * Recomputes `applied_cents`, `credited_cents`, `written_off_cents`, `balance_cents` and the status
 * of one sent invoice or credit note from its rows. Drafts and voids are left alone.
 */
export const refreshInvoice = scoped(async function refreshInvoice(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<void> {
  await tx.execute(
    sql`with sums as (
          select
            coalesce((select sum(a.amount_cents) from ledger.payment_applications a
                       where a.org_id = i.org_id and a.removed_at is null and a.payment_id is not null and a.invoice_id = i.id), 0)
              + coalesce((select sum(a.amount_cents) from ledger.payment_applications a
                       where a.org_id = i.org_id and a.removed_at is null and a.credit_note_id = i.id), 0)
              + coalesce((select sum(p.amount_cents) from ledger.payments p
                       where p.org_id = i.org_id and p.kind = 'refund' and p.refund_of_credit_note_id = i.id), 0) as applied,
            coalesce((select sum(a.amount_cents) from ledger.payment_applications a
                       where a.org_id = i.org_id and a.removed_at is null and a.credit_note_id is not null and a.invoice_id = i.id), 0) as credited,
            coalesce((select sum(w.amount_cents) from ledger.write_offs w
                       where w.org_id = i.org_id and w.status = 'posted' and w.invoice_id = i.id), 0) as written_off
            from ledger.invoices i where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid
        )
        update ledger.invoices i
           set applied_cents = sums.applied, credited_cents = sums.credited, written_off_cents = sums.written_off,
               balance_cents = i.total_cents - sums.applied - sums.credited - sums.written_off,
               status = case
                 when i.kind = 'credit_note' then case when i.total_cents - sums.applied <= 0 then 'applied' else 'open' end
                 when i.total_cents - sums.applied - sums.credited - sums.written_off = 0 then 'paid'
                 when sums.applied + sums.credited + sums.written_off > 0 then 'partially_paid'
                 else 'sent' end,
               version = version + 1, updated_at = now()
          from sums
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid and i.status not in ('draft', 'void')`,
  );
}, 1);

/** Recomputes a received payment's unapplied amount from its live applications and its refunds. */
export const refreshPayment = scoped(async function refreshPayment(
  tx: Transaction,
  ctx: DomainContext,
  paymentId: string,
): Promise<void> {
  await tx.execute(
    sql`update ledger.payments p
           set unapplied_cents = case when p.voided_at is not null then 0 else p.amount_cents
                 - coalesce((select sum(a.amount_cents) from ledger.payment_applications a where a.org_id = p.org_id and a.payment_id = p.id and a.removed_at is null), 0)
                 - coalesce((select sum(r.amount_cents) from ledger.payments r where r.org_id = p.org_id and r.kind = 'refund' and r.refund_of_payment_id = p.id and r.voided_at is null), 0) end,
               version = version + 1, updated_at = now()
         where p.org_id = ${ctx.orgId}::uuid and p.id = ${paymentId}::uuid and p.kind = 'received'`,
  );
}, 1);

/** Locks several invoices in a fixed order (by id), so two writers never wait on each other. */
export const lockInvoices = scoped(async function lockInvoices(
  tx: Transaction,
  ctx: DomainContext,
  ids: readonly string[],
): Promise<Map<string, InvoiceHead>> {
  const out = new Map<string, InvoiceHead>();
  for (const id of [...new Set(ids)].sort()) out.set(id, await lockInvoice(tx, ctx, id));
  return out;
}, 1);

export interface PaymentHead {
  readonly id: string;
  readonly kind: 'received' | 'refund';
  readonly number: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly receivedOn: string;
  readonly amountCents: bigint;
  readonly unappliedCents: bigint;
  readonly depositToAccountId: string;
  readonly depositId: string | null;
  readonly lastEntryId: string | null;
  readonly isSample: boolean;
  readonly voided: boolean;
}

/** Locks one payment row FOR UPDATE and reads it. */
export const lockPayment = scoped(async function lockPayment(
  tx: Transaction,
  ctx: DomainContext,
  id: string,
): Promise<PaymentHead> {
  if (!isUuid(id)) throw notFound('That payment');
  const result = await tx.execute<{
    id: string;
    kind: 'received' | 'refund';
    number: string | null;
    customer_id: string;
    customer_name: string;
    received_on: string;
    amount: string;
    unapplied: string;
    deposit_to_account_id: string;
    deposit_id: string | null;
    last_entry_id: string | null;
    is_sample: boolean;
    voided: boolean;
  }>(
    sql`select p.id, p.kind, p.number, p.customer_id, c.name as customer_name, p.received_on::text, p.amount_cents::text as amount, p.unapplied_cents::text as unapplied,
               p.deposit_to_account_id, p.deposit_id, p.last_entry_id, p.is_sample, p.voided_at is not null as voided
          from ledger.payments p join core.customers c on c.id = p.customer_id
         where p.org_id = ${ctx.orgId}::uuid and p.id = ${id}::uuid for update of p`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('That payment');
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    customerId: row.customer_id,
    customerName: row.customer_name,
    receivedOn: row.received_on,
    amountCents: BigInt(row.amount),
    unappliedCents: BigInt(row.unapplied),
    depositToAccountId: row.deposit_to_account_id,
    depositId: row.deposit_id,
    lastEntryId: row.last_entry_id,
    isSample: row.is_sample,
    voided: row.voided,
  };
}, 1);

/** The id of a system account in the org's chart. */
export const systemAccountId = scoped(async function systemAccountId(
  tx: Transaction,
  ctx: DomainContext,
  key: string,
): Promise<string> {
  const result = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = ${key} limit 1`,
  );
  const id = result.rows[0]?.id;
  if (!id)
    throw invalid(
      `The chart of accounts is missing a system account (${key}). Open Settings, Chart of accounts.`,
    );
  return id;
}, 1);

/**
 * Checks an account a person picked for money in or out: it must be a live account of the given
 * subtypes. Returns its id.
 */
export const checkAccount = scoped(async function checkAccount(
  tx: Transaction,
  ctx: DomainContext,
  accountId: string,
  allowed: { readonly subtypes?: readonly string[]; readonly types?: readonly string[] },
  field: string,
  words: string,
): Promise<string> {
  if (!isUuid(accountId)) throw invalid(`Pick ${words}.`, { [field]: `Pick ${words}.` });
  const result = await tx.execute<{ type: string; subtype: string; archived: boolean }>(
    sql`select type, subtype, archived_at is not null as archived from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${accountId}::uuid`,
  );
  const row = result.rows[0];
  const ok =
    row &&
    !row.archived &&
    (!allowed.subtypes || allowed.subtypes.includes(row.subtype)) &&
    (!allowed.types || allowed.types.includes(row.type));
  if (!ok) throw invalid(`Pick ${words}.`, { [field]: `Pick ${words}.` });
  return accountId;
}, 1);

/** A date a person typed: a real date, never before `notBefore` (with the reason in the message). */
export function checkDate(
  value: string,
  field: string,
  notBefore: readonly { readonly date: string; readonly why: string }[] = [],
): string {
  if (!isIsoDate(value)) throw invalid('Pick a date.', { [field]: 'Pick a date.' });
  for (const rule of notBefore) if (value < rule.date) throw invalid(rule.why, { [field]: rule.why });
  return value;
}

/** Marks pending promises kept once what they promised is paid (4.6.3). Runs after money comes in. */
export const settlePromises = scoped(async function settlePromises(
  tx: Transaction,
  ctx: DomainContext,
  customerId: string,
): Promise<number> {
  const result = await tx.execute<{ id: string }>(
    sql`update ledger.promises p set status = 'kept', resolved_at = now(), updated_at = now()
         where p.org_id = ${ctx.orgId}::uuid and p.customer_id = ${customerId}::uuid and p.status = 'pending'
           and (
             (select coalesce(sum(i.balance_cents), 0) from ledger.invoices i where i.org_id = p.org_id and i.id = any(p.invoice_ids) and i.status in ('sent', 'partially_paid')) = 0
             or (p.amount_cents is not null and
                 (select coalesce(sum(a.amount_cents), 0) from ledger.payment_applications a
                   where a.org_id = p.org_id and a.removed_at is null and a.invoice_id = any(p.invoice_ids) and a.created_at >= p.created_at) >= p.amount_cents)
           )
     returning p.id`,
  );
  for (const row of result.rows)
    await logActivity(tx, ctx, {
      verb: 'promise.kept',
      entityType: 'promise',
      entityId: row.id,
      meta: { customerId },
    });
  return result.rows.length;
}, 1);
