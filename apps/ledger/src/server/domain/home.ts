/**
 * The Money home headline (docs/ledger/SPEC.md 6): what customers owe and what you owe, read from
 * the books (journal lines of the AR and AP system accounts) as of today in the workspace's time zone,
 * so a bill dated next week is not counted yet and the numbers tie to the AP aging and the balance
 * sheet for today. What you owe is read only for a person who may read bills (`ap:read`), so the number
 * never leaves the server for anyone else (DYN-14). Cents leave as strings.
 */
import 'server-only';
import { ledgerAllows } from '@kitstak/ledger-bridge/authorize';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from './_shared';
import { ledgerAccessFor } from './access';
import { orgToday } from './invoices';

export interface MoneyHeadline {
  /** Debit balance of AR, whole cents as a decimal string. */
  readonly owedToYouCents: string;
  /** Credit balance of AP, whole cents as a decimal string. Null for a person who may not read bills. */
  readonly youOweCents: string | null;
  /** The day both balances are for (today in the workspace's time zone). */
  readonly asOf: string;
}

export const moneyHeadline = scoped(async function moneyHeadline(ctx: DomainContext): Promise<MoneyHeadline> {
  const [asOf, access] = await Promise.all([orgToday(ctx), ledgerAccessFor(ctx)]);
  const seesBills = ledgerAllows(ctx, access.assignments, 'ap:read');
  const accounts = seesBills ? sql`('ar', 'ap')` : sql`('ar')`;
  const result = await db.execute<{ ar: string | null; ap: string | null }>(
    sql`select
          coalesce(sum(case when a.system_key = 'ar' then l.debit_cents - l.credit_cents else 0 end), 0)::text as ar,
          coalesce(sum(case when a.system_key = 'ap' then l.credit_cents - l.debit_cents else 0 end), 0)::text as ap
          from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
         where l.org_id = ${ctx.orgId}::uuid and a.system_key in ${accounts} and l.entry_date <= ${asOf}::date`,
  );
  const row = result.rows[0];
  return { owedToYouCents: row?.ar ?? '0', youOweCents: seesBills ? (row?.ap ?? '0') : null, asOf };
});

export interface NeedsYou {
  readonly drafts: number;
  readonly writeOffsWaiting: number;
  readonly promisesMissed: number;
  readonly promisesDue: number;
  readonly disputesOpen: number;
  readonly creditsToApply: number;
  readonly paymentsToDeposit: number;
  /** Recurring invoices set to send on their own whose last send did not go. */
  readonly autoSendFailed: number;
  /** Sent invoices whose WMS bill changed after sending, not marked handled yet. */
  readonly wmsChangedAfterSending: number;
}

/** The "Needs you" counts of Money home (SPEC 6) that Phases 2 and 3 can answer. */
export const needsYou = scoped(async function needsYou(ctx: DomainContext): Promise<NeedsYou> {
  const result = await db.execute<{
    drafts: number;
    waiting: number;
    missed: number;
    due: number;
    disputes: number;
    credits: number;
    deposit: number;
    autosend: number;
    wms_changed: number;
  }>(
    sql`select
          (select count(*)::int from ledger.invoices where org_id = ${ctx.orgId}::uuid and status = 'draft' and deleted_at is null) as drafts,
          (select count(*)::int from ledger.write_offs where org_id = ${ctx.orgId}::uuid and status = 'waiting_approval') as waiting,
          (select count(*)::int from ledger.promises where org_id = ${ctx.orgId}::uuid and status = 'missed' and resolved_at > now() - interval '30 days') as missed,
          (select count(*)::int from ledger.promises where org_id = ${ctx.orgId}::uuid and status = 'pending' and promised_date <= current_date + 2) as due,
          (select count(*)::int from ledger.disputes where org_id = ${ctx.orgId}::uuid and status = 'open') as disputes,
          (select count(*)::int from ledger.payments where org_id = ${ctx.orgId}::uuid and kind = 'received' and unapplied_cents > 0) as credits,
          (select count(*)::int from ledger.payments p join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
            where p.org_id = ${ctx.orgId}::uuid and p.kind = 'received' and p.voided_at is null and p.deposit_id is null and a.system_key = 'undeposited') as deposit,
          (select count(*)::int from ledger.recurring_invoices where org_id = ${ctx.orgId}::uuid and active and send_mode = 'send' and last_send_error is not null) as autosend,
          (select count(*)::int from ledger.invoices where org_id = ${ctx.orgId}::uuid and source = 'wms' and status <> 'draft' and deleted_at is null
              and source_flag is not null and source_flag_cleared_at is null) as wms_changed`,
  );
  const row = result.rows[0]!;
  return {
    drafts: row.drafts,
    writeOffsWaiting: row.waiting,
    promisesMissed: row.missed,
    promisesDue: row.due,
    disputesOpen: row.disputes,
    creditsToApply: row.credits,
    paymentsToDeposit: row.deposit,
    autoSendFailed: row.autosend,
    wmsChangedAfterSending: row.wms_changed,
  };
});
