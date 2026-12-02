/**
 * The Money home headline (docs/ledger/SPEC.md 6): what customers owe and what you owe, read from
 * the books (`account_month_totals` of the AR and AP system accounts). Cents leave as strings.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from './_shared';

export interface MoneyHeadline {
  /** Debit balance of AR, whole cents as a decimal string. */
  readonly owedToYouCents: string;
  /** Credit balance of AP, whole cents as a decimal string. */
  readonly youOweCents: string;
}

export const moneyHeadline = scoped(async function moneyHeadline(ctx: DomainContext): Promise<MoneyHeadline> {
  const result = await db.execute<{ ar: string | null; ap: string | null }>(
    sql`select
          (select coalesce(sum(t.debit_cents - t.credit_cents), 0)::text from ledger.account_month_totals t join ledger.accounts a on a.id = t.account_id
            where t.org_id = ${ctx.orgId}::uuid and a.system_key = 'ar') as ar,
          (select coalesce(sum(t.credit_cents - t.debit_cents), 0)::text from ledger.account_month_totals t join ledger.accounts a on a.id = t.account_id
            where t.org_id = ${ctx.orgId}::uuid and a.system_key = 'ap') as ap`,
  );
  const row = result.rows[0];
  return { owedToYouCents: row?.ar ?? '0', youOweCents: row?.ap ?? '0' };
});

export interface NeedsYou {
  readonly drafts: number;
  readonly writeOffsWaiting: number;
  readonly promisesMissed: number;
  readonly promisesDue: number;
  readonly disputesOpen: number;
  readonly creditsToApply: number;
  readonly paymentsToDeposit: number;
}

/** The "Needs you" counts of Money home (SPEC 6) that Phases 2 and 3 can answer. */
export const needsYou = scoped(async function needsYou(ctx: DomainContext): Promise<NeedsYou> {
  const result = await db.execute<{ drafts: number; waiting: number; missed: number; due: number; disputes: number; credits: number; deposit: number }>(
    sql`select
          (select count(*)::int from ledger.invoices where org_id = ${ctx.orgId}::uuid and status = 'draft' and deleted_at is null) as drafts,
          (select count(*)::int from ledger.write_offs where org_id = ${ctx.orgId}::uuid and status = 'waiting_approval') as waiting,
          (select count(*)::int from ledger.promises where org_id = ${ctx.orgId}::uuid and status = 'missed' and resolved_at > now() - interval '30 days') as missed,
          (select count(*)::int from ledger.promises where org_id = ${ctx.orgId}::uuid and status = 'pending' and promised_date <= current_date + 2) as due,
          (select count(*)::int from ledger.disputes where org_id = ${ctx.orgId}::uuid and status = 'open') as disputes,
          (select count(*)::int from ledger.payments where org_id = ${ctx.orgId}::uuid and kind = 'received' and unapplied_cents > 0) as credits,
          (select count(*)::int from ledger.payments p join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
            where p.org_id = ${ctx.orgId}::uuid and p.kind = 'received' and p.deposit_id is null and a.system_key = 'undeposited') as deposit`,
  );
  const row = result.rows[0]!;
  return { drafts: row.drafts, writeOffsWaiting: row.waiting, promisesMissed: row.missed, promisesDue: row.due, disputesOpen: row.disputes, creditsToApply: row.credits, paymentsToDeposit: row.deposit };
});
