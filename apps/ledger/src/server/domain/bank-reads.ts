/**
 * Reads for Bank (docs/ledger/SPEC.md 6 `/bank`, `/bank/[accountId]`, `/bank/[accountId]/reconcile`):
 * each account with its Ledger balance, last statement and lines to match; one account's lines with
 * the best suggestion beside each; every option for "Pick another"; the reconcile figures; the
 * unmatched lines report; the nav badge and the Home facts. Every read needs `money:read`. Cents
 * leave as decimal strings.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import { toCsv } from '@/lib/csv';
import {
  assignSuggestions,
  ruleFor,
  suggestMatches,
  type MatchEntityType,
  type MatchLine,
  type MatchRecord,
  type Suggestion,
  type WaitingPayment,
} from '@/lib/calc/match';
import type { ReconcileFigures } from '@/lib/calc/reconcile';
import { addDays, formatIsoDate, isIsoDate } from '@/lib/dates';
import { centsToInput, formatCents } from '@/lib/money';
import { requireRight } from './access';
import {
  accountRecords,
  bankAccountHead,
  bankAccountHeads,
  ensureBankAccounts,
  waitingPayments,
  type BankAccountHead,
} from './bank-core';
import { matchPools } from './bank-match';
import { HIDDEN_VENDOR, isPayable, payableLabel, seesPayables } from './payables-view';
import { orgToday } from './invoices';
import { reconcileFigures, type UnclearedRecord } from './reconciliations';
import { isUuid, type DomainContext } from './_shared';

/* ------------------------------------------------------------------ shapes */

export type MatchChoiceDto =
  | {
      readonly kind: 'records';
      readonly items: readonly {
        readonly type: Exclude<MatchEntityType, 'journal_entry'>;
        readonly id: string;
      }[];
    }
  | { readonly kind: 'payments'; readonly paymentIds: readonly string[]; readonly feeCents: string }
  | { readonly kind: 'transfer_pair'; readonly otherLineId: string };

export interface SuggestionDto {
  readonly key: string;
  readonly kind: Suggestion['kind'];
  readonly title: string;
  /** One line per record in it: "PMT-1003 from Copperline, Nov 24, $3,692.50". */
  readonly parts: readonly string[];
  readonly reasons: readonly string[];
  readonly choice: MatchChoiceDto;
  /** True for the strongest kind: a record in Ledger with the same amount, close in date. */
  readonly strong: boolean;
}

export interface LineMatchDto {
  readonly type: MatchEntityType;
  readonly label: string;
  readonly amountCents: string;
  readonly href: string | null;
}

export interface BankLineDto {
  readonly id: string;
  readonly postedOn: string;
  readonly amountCents: string;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly status: 'unmatched' | 'matched' | 'not_ours';
  readonly note: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly matches: readonly LineMatchDto[];
  readonly best: SuggestionDto | null;
  readonly otherCount: number;
  readonly rule: {
    readonly id: string;
    readonly contains: string;
    readonly accountId: string | null;
    readonly accountLabel: string | null;
    readonly vendorId: string | null;
    readonly vendorName: string | null;
    readonly memo: string | null;
  } | null;
  readonly reconciledTo: string | null;
}

export interface BankAccountSummary {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly number: string;
  readonly kind: 'bank' | 'card';
  readonly last4: string | null;
  /** Ledger's balance, money in positive (a card you owe on is below zero). */
  readonly ledgerBalanceCents: string;
  readonly unmatched: number;
  readonly lines: number;
  readonly lastStatement: { readonly date: string; readonly balanceCents: string } | null;
  readonly lastImportAt: string | null;
  readonly lastMatchedOn: string | null;
  readonly reconciledTo: string | null;
  readonly openingBalanceCents: string;
  readonly openingDate: string | null;
  /**
   * Why "In Ledger" and "Last statement" differ, when asked for (the Bank page). Each part is what it
   * adds to Ledger's side: records dated after the statement, records the bank had not shown by then,
   * lines on the statement that are not in Ledger (waiting or not ours), and whatever is left.
   */
  readonly statementGap: StatementGap | null;
}

export interface StatementGap {
  readonly totalCents: string;
  readonly afterCents: string;
  readonly notClearedCents: string;
  readonly bankOnlyCents: string;
  readonly otherCents: string;
}

const money = (cents: bigint) => formatCents(cents);
const short = (iso: string) => formatIsoDate(iso);

function hrefFor(type: MatchEntityType, id: string, number: string | null): string | null {
  if (type === 'payment' || type === 'refund') return `/payments/${encodeURIComponent(id)}`;
  if (type === 'deposit') return '/payments?tab=deposits';
  if (type === 'bill_payment') return '/bills/pay';
  if (type === 'expense') return `/expenses/${encodeURIComponent(number ?? id)}`;
  if (type === 'reimbursement_payment') return '/expenses/pay';
  if (type === 'journal_entry') return number ? `/journal/${encodeURIComponent(number)}` : null;
  return '/bank#transfers';
}

/** `payables` is false for a reader without `ap:read`, who gets the kind of record and its amount only. */
export function suggestionDto(suggestion: Suggestion, payables: boolean): SuggestionDto {
  if (suggestion.kind === 'record') {
    const record: MatchRecord = suggestion.record;
    const label = payableLabel(payables, record.type, record.label);
    return {
      key: `${record.type}:${record.id}`,
      kind: 'record',
      title: label,
      parts: [`${label}, ${short(record.date)}, ${money(record.amountCents)}`],
      reasons: suggestion.reasons,
      choice: { kind: 'records', items: [{ type: record.type, id: record.id }] },
      strong: suggestion.tier <= 1 && suggestion.daysApart <= 5,
    };
  }
  if (suggestion.kind === 'payments') {
    const payments: readonly WaitingPayment[] = suggestion.payments;
    return {
      key: `payments:${payments.map((payment) => payment.id).join(',')}`,
      kind: 'payments',
      title:
        payments.length === 1
          ? `Deposit ${payments[0]!.label}`
          : `Deposit ${payments.length} payments together`,
      parts: payments.map(
        (payment) => `${payment.label}, ${short(payment.date)}, ${money(payment.amountCents)}`,
      ),
      reasons: suggestion.reasons,
      choice: { kind: 'payments', paymentIds: payments.map((payment) => payment.id), feeCents: '0' },
      strong: false,
    };
  }
  return {
    key: `line:${suggestion.line.id}`,
    kind: 'transfer_pair',
    title: `Transfer ${suggestion.line.amountCents > BigInt(0) ? 'to' : 'from'} ${suggestion.line.accountName}`,
    parts: [
      `${suggestion.line.accountName}: ${suggestion.line.description}, ${short(suggestion.line.postedOn)}, ${money(suggestion.line.amountCents)}`,
    ],
    reasons: suggestion.reasons,
    choice: { kind: 'transfer_pair', otherLineId: suggestion.line.id },
    strong: false,
  };
}

/* ------------------------------------------------------------------ overview */

export const bankOverview = scoped(async function bankOverview(
  ctx: DomainContext,
  options: { readonly explainGaps?: boolean } = {},
): Promise<{
  readonly accounts: readonly BankAccountSummary[];
  readonly imports: readonly {
    readonly id: string;
    readonly accountName: string;
    readonly bankAccountId: string;
    readonly fileName: string | null;
    readonly format: string;
    readonly lines: number;
    readonly added: number;
    readonly alreadyIn: number;
    readonly at: string;
    readonly by: string | null;
    readonly againCount: number;
    readonly lastAgainAt: string | null;
  }[];
  readonly transfers: readonly {
    readonly id: string;
    readonly date: string;
    readonly fromName: string;
    readonly toName: string;
    readonly amountCents: string;
    readonly memo: string | null;
    readonly voided: boolean;
    readonly voidReason: string | null;
    readonly matched: boolean;
  }[];
  readonly unmatchedTotal: number;
  readonly today: string;
}> {
  await requireRight(ctx, 'money:read');
  await ensureBankAccounts(db, ctx);
  const heads = await bankAccountHeads(db, ctx);
  const [facts, imports, transfers] = await Promise.all([
    db.execute<{
      id: string;
      balance: string;
      unmatched: number;
      lines: number;
      statement_date: string | null;
      statement_balance: string | null;
      import_at: string | null;
      matched_on: string | null;
      reconciled_to: string | null;
    }>(
      sql`select b.id,
                 coalesce((select sum(t.debit_cents - t.credit_cents) from ledger.account_month_totals t where t.org_id = b.org_id and t.account_id = b.account_id), 0)::text as balance,
                 (select count(*)::int from ledger.bank_lines l where l.org_id = b.org_id and l.bank_account_id = b.id and l.status = 'unmatched') as unmatched,
                 (select count(*)::int from ledger.bank_lines l where l.org_id = b.org_id and l.bank_account_id = b.id) as lines,
                 (select i.statement_end_date::text from ledger.bank_imports i where i.org_id = b.org_id and i.bank_account_id = b.id and i.statement_end_date is not null order by i.statement_end_date desc, i.created_at desc limit 1) as statement_date,
                 (select i.statement_end_balance_cents::text from ledger.bank_imports i where i.org_id = b.org_id and i.bank_account_id = b.id and i.statement_end_date is not null order by i.statement_end_date desc, i.created_at desc limit 1) as statement_balance,
                 (select max(i.created_at)::text from ledger.bank_imports i where i.org_id = b.org_id and i.bank_account_id = b.id) as import_at,
                 (select max(l.posted_on)::text from ledger.bank_lines l where l.org_id = b.org_id and l.bank_account_id = b.id and l.status <> 'unmatched') as matched_on,
                 (select max(r.statement_end_date)::text from ledger.reconciliations r where r.org_id = b.org_id and r.bank_account_id = b.id and r.status = 'finished') as reconciled_to
            from ledger.bank_accounts b where b.org_id = ${ctx.orgId}::uuid`,
    ),
    // One row per file: bringing the same file in again adds nothing, so it folds into the first row as "brought in again".
    db.execute<{
      id: string;
      account: string;
      bank_account_id: string;
      file_name: string | null;
      format: string;
      line_count: number;
      new_count: number;
      duplicate_count: number;
      at: string;
      by: string | null;
      again: number;
      last_again: string | null;
    }>(
      sql`select * from (
            select distinct on (i.bank_account_id, i.file_hash)
                   i.id, a.name as account, i.bank_account_id, i.file_name, i.format, i.line_count, i.new_count, i.duplicate_count, i.created_at::text as at, u.name as by,
                   (count(*) over (partition by i.bank_account_id, i.file_hash))::int - 1 as again,
                   (max(i.created_at) over (partition by i.bank_account_id, i.file_hash))::text as last_again
              from ledger.bank_imports i join ledger.bank_accounts b on b.org_id = i.org_id and b.id = i.bank_account_id join ledger.accounts a on a.org_id = b.org_id and a.id = b.account_id
              left join core."user" u on u.id = i.created_by
             where i.org_id = ${ctx.orgId}::uuid
             order by i.bank_account_id, i.file_hash, i.created_at
          ) f order by f.last_again desc limit 10`,
    ),
    db.execute<{
      id: string;
      date: string;
      from_name: string;
      to_name: string;
      amount: string;
      memo: string | null;
      voided: boolean;
      void_reason: string | null;
      matched: boolean;
    }>(
      sql`select t.id, t.transferred_on::text as date, fa.name as from_name, ta.name as to_name, t.amount_cents::text as amount, t.memo, t.voided_at is not null as voided, t.void_reason,
                 exists (select 1 from ledger.bank_matches m where m.org_id = t.org_id and m.entity_type = 'transfer' and m.entity_id = t.id and m.removed_at is null) as matched
            from ledger.transfers t join ledger.accounts fa on fa.org_id = t.org_id and fa.id = t.from_account_id join ledger.accounts ta on ta.org_id = t.org_id and ta.id = t.to_account_id
           where t.org_id = ${ctx.orgId}::uuid order by t.transferred_on desc, t.created_at desc limit 20`,
    ),
  ]);
  const byId = new Map(facts.rows.map((row) => [row.id, row]));
  const accounts = heads.map((head) => {
    const row = byId.get(head.id);
    return {
      id: head.id,
      accountId: head.accountId,
      name: head.name,
      number: head.number,
      kind: head.kind,
      last4: head.last4,
      ledgerBalanceCents: row?.balance ?? '0',
      unmatched: row?.unmatched ?? 0,
      lines: row?.lines ?? 0,
      lastStatement:
        row?.statement_date && row.statement_balance !== null
          ? { date: row.statement_date, balanceCents: row.statement_balance }
          : null,
      lastImportAt: row?.import_at ?? null,
      lastMatchedOn: row?.matched_on ?? null,
      reconciledTo: row?.reconciled_to ?? null,
      openingBalanceCents: head.openingBalanceCents.toString(),
      openingDate: head.openingDate,
      statementGap: null as StatementGap | null,
    };
  });
  if (options.explainGaps) {
    for (const [index, account] of accounts.entries()) {
      const head = heads.find((row) => row.id === account.id);
      if (!head || !account.lastStatement) continue;
      const ledger = BigInt(account.ledgerBalanceCents);
      const statement = BigInt(account.lastStatement.balanceCents);
      if (ledger === statement) continue;
      const figures = await reconcileFigures(db, ctx, head, account.lastStatement.date, statement);
      const books = figures.books!;
      const after = ledger - books.bookEndCents;
      const notCleared = books.unclearedInCents - books.unclearedOutCents;
      const bankOnly = -(books.notOursCents + figures.waitingCents);
      const other = ledger - statement - after - notCleared - bankOnly;
      accounts[index] = {
        ...account,
        statementGap: {
          totalCents: (ledger - statement).toString(),
          afterCents: after.toString(),
          notClearedCents: notCleared.toString(),
          bankOnlyCents: bankOnly.toString(),
          otherCents: other.toString(),
        },
      };
    }
  }
  return {
    accounts,
    imports: imports.rows.map((row) => ({
      id: row.id,
      accountName: row.account,
      bankAccountId: row.bank_account_id,
      fileName: row.file_name,
      format: row.format,
      lines: row.line_count,
      added: row.new_count,
      alreadyIn: row.duplicate_count,
      at: row.at,
      by: row.by,
      againCount: row.again,
      lastAgainAt: row.again > 0 ? row.last_again : null,
    })),
    transfers: transfers.rows.map((row) => ({
      id: row.id,
      date: row.date,
      fromName: row.from_name,
      toName: row.to_name,
      amountCents: row.amount,
      memo: row.memo,
      voided: row.voided,
      voidReason: row.void_reason,
      matched: row.matched,
    })),
    unmatchedTotal: accounts.reduce((sum, account) => sum + account.unmatched, 0),
    today: await orgToday(ctx),
  };
});

/** The nav badge (SPEC 6 "Bank (badge: unmatched lines)"): null for people who cannot read money. */
export const unmatchedCount = scoped(async function unmatchedCount(
  ctx: DomainContext,
  seesMoney: boolean,
): Promise<number | null> {
  if (!seesMoney) return null;
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and status = 'unmatched'`,
  );
  return result.rows[0]?.n ?? 0;
});

/** Home: cash in each account and the lines waiting for a match. */
export const bankHome = scoped(async function bankHome(ctx: DomainContext): Promise<{
  readonly accounts: readonly Pick<
    BankAccountSummary,
    'id' | 'name' | 'kind' | 'ledgerBalanceCents' | 'unmatched' | 'lastMatchedOn'
  >[];
  readonly unmatched: number;
}> {
  const overview = await bankOverview(ctx);
  return {
    accounts: overview.accounts.map(({ id, name, kind, ledgerBalanceCents, unmatched, lastMatchedOn }) => ({
      id,
      name,
      kind,
      ledgerBalanceCents,
      unmatched,
      lastMatchedOn,
    })),
    unmatched: overview.unmatchedTotal,
  };
});

/* ------------------------------------------------------------------ one account */

export const BANK_VIEWS = ['to_match', 'matched', 'not_ours', 'all'] as const;
export type BankView = (typeof BANK_VIEWS)[number];

const VIEW_WHERE = {
  to_match: sql`l.status = 'unmatched'`,
  matched: sql`l.status = 'matched'`,
  not_ours: sql`l.status = 'not_ours'`,
  all: sql`true`,
} as const;

export interface BankAccountView {
  readonly account: BankAccountSummary;
  readonly view: BankView;
  readonly counts: Readonly<Record<BankView, number>>;
  readonly lines: readonly BankLineDto[];
  readonly truncated: boolean;
  readonly rules: readonly {
    readonly id: string;
    readonly bankAccountId: string | null;
    readonly contains: string;
    readonly accountId: string | null;
    readonly accountLabel: string | null;
    readonly vendorId: string | null;
    readonly vendorName: string | null;
    readonly memo: string | null;
    readonly active: boolean;
    readonly forAll: boolean;
  }[];
  readonly options: {
    readonly customers: readonly { readonly id: string; readonly label: string }[];
    readonly vendors: readonly { readonly id: string; readonly label: string }[];
    readonly accounts: readonly { readonly id: string; readonly label: string; readonly type: string }[];
    readonly otherAccounts: readonly { readonly id: string; readonly label: string }[];
    readonly feeAccountId: string | null;
    readonly expenseAccounts: readonly { readonly id: string; readonly label: string }[];
  };
  readonly strongCount: number;
}

export const bankAccountView = scoped(async function bankAccountView(
  ctx: DomainContext,
  id: string,
  filter: {
    readonly view?: string | null;
    readonly from?: string | null;
    readonly to?: string | null;
    readonly q?: string | null;
  } = {},
): Promise<BankAccountView> {
  const overview = await bankOverview(ctx);
  const payables = await seesPayables(ctx);
  const account = overview.accounts.find((row) => row.id === id);
  if (!account) throw notFound('That bank account');
  const head = await bankAccountHead(db, ctx, id);
  const view: BankView = (BANK_VIEWS as readonly string[]).includes(filter.view ?? '')
    ? (filter.view as BankView)
    : account.unmatched > 0
      ? 'to_match'
      : 'all';
  const from = filter.from && isIsoDate(filter.from) ? filter.from : null;
  const to = filter.to && isIsoDate(filter.to) ? filter.to : null;
  const q = filter.q?.trim().slice(0, 80) ?? '';
  const dates = sql`${from ? sql`and l.posted_on >= ${from}::date` : sql``} ${to ? sql`and l.posted_on <= ${to}::date` : sql``} ${q ? sql`and (l.description ilike ${`%${q}%`} or l.check_number ilike ${`%${q}%`} or l.amount_cents::text = ${q.replace(/[^0-9-]/g, '') || '0'})` : sql``}`;
  const limit = 300;
  const [rows, counts, rules, options] = await Promise.all([
    db.execute<{
      id: string;
      posted_on: string;
      amount: string;
      description: string;
      check_number: string | null;
      status: BankLineDto['status'];
      note: string | null;
      decided_by: string | null;
      decided_at: string | null;
      reconciled_to: string | null;
    }>(
      sql`select l.id, l.posted_on::text, l.amount_cents::text as amount, l.description, l.check_number, l.status, l.note, u.name as decided_by, l.decided_at::text,
                 (select max(r.statement_end_date)::text from ledger.reconciliations r where r.org_id = l.org_id and r.status = 'finished' and l.id = any(r.matched_line_ids)) as reconciled_to
            from ledger.bank_lines l left join core."user" u on u.id = l.decided_by
           where l.org_id = ${ctx.orgId}::uuid and l.bank_account_id = ${id}::uuid and ${VIEW_WHERE[view]} ${dates}
           order by l.posted_on ${view === 'to_match' ? sql`asc` : sql`desc`}, l.amount_cents desc, l.id limit ${limit + 1}`,
    ),
    db.execute<{ unmatched: number; matched: number; not_ours: number; total: number }>(
      sql`select count(*) filter (where status = 'unmatched')::int as unmatched, count(*) filter (where status = 'matched')::int as matched,
                 count(*) filter (where status = 'not_ours')::int as not_ours, count(*)::int as total
            from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and bank_account_id = ${id}::uuid`,
    ),
    db.execute<{
      id: string;
      bank_account_id: string | null;
      contains: string;
      account_id: string | null;
      account_label: string | null;
      vendor_id: string | null;
      vendor_name: string | null;
      memo: string | null;
      active: boolean;
      position: number;
    }>(
      sql`select r.id, r.bank_account_id, r.contains, r.account_id, a.number || ' ' || a.name as account_label, r.vendor_id, v.name as vendor_name, r.memo, r.active, r.position
            from ledger.bank_rules r left join ledger.accounts a on a.org_id = r.org_id and a.id = r.account_id left join core.vendors v on v.id = r.vendor_id
           where r.org_id = ${ctx.orgId}::uuid and (r.bank_account_id is null or r.bank_account_id = ${id}::uuid) order by r.position, r.created_at`,
    ),
    bankFormOptions(ctx, head, payables),
  ]);
  const list = rows.rows.slice(0, limit);
  const matched = list.filter((row) => row.status === 'matched').map((row) => row.id);
  const matchRows =
    matched.length > 0 ? await lineMatches(ctx, matched, payables) : new Map<string, LineMatchDto[]>();
  const unmatched = list.filter((row) => row.status === 'unmatched');
  let suggestions = new Map<string, { best: Suggestion | null; all: readonly Suggestion[] }>();
  if (unmatched.length > 0) {
    const lineInputs: MatchLine[] = unmatched.map((row) => ({
      id: row.id,
      postedOn: row.posted_on,
      amountCents: BigInt(row.amount),
      description: row.description,
      checkNumber: row.check_number,
      accountKind: head.kind,
    }));
    const dates = lineInputs.map((line) => line.postedOn).sort();
    const pools = await matchPools(ctx, head, dates[0]!, dates.at(-1)!);
    suggestions = new Map(assignSuggestions(lineInputs, pools));
  }
  const ruleRows = rules.rows.map((row) => ({
    id: row.id,
    bankAccountId: row.bank_account_id,
    contains: row.contains,
    accountId: row.account_id,
    accountLabel: row.account_label,
    vendorId: row.vendor_id,
    // The id stays, so saving the rule keeps its vendor.
    vendorName: payables || !row.vendor_id ? row.vendor_name : HIDDEN_VENDOR,
    memo: row.memo,
    active: row.active,
    position: row.position,
  }));
  const lines: BankLineDto[] = list.map((row) => {
    const found = suggestions.get(row.id);
    const rule = row.status === 'unmatched' ? ruleFor(ruleRows, row.description, id) : null;
    return {
      id: row.id,
      postedOn: row.posted_on,
      amountCents: row.amount,
      description: row.description,
      checkNumber: row.check_number,
      status: row.status,
      note: row.note,
      decidedBy: row.decided_by,
      decidedAt: row.decided_at,
      matches: matchRows.get(row.id) ?? [],
      best: found?.best ? suggestionDto(found.best, payables) : null,
      otherCount: found ? Math.max(0, found.all.length - (found.best ? 1 : 0)) : 0,
      rule: rule
        ? {
            id: rule.id,
            contains: rule.contains,
            accountId: rule.accountId,
            accountLabel: rule.accountLabel,
            vendorId: rule.vendorId,
            vendorName: rule.vendorName,
            memo: rule.memo,
          }
        : null,
      reconciledTo: row.reconciled_to,
    };
  });
  const count = counts.rows[0]!;
  return {
    account,
    view,
    counts: { to_match: count.unmatched, matched: count.matched, not_ours: count.not_ours, all: count.total },
    lines,
    truncated: rows.rows.length > limit,
    rules: ruleRows.map((rule) => ({
      id: rule.id,
      bankAccountId: rule.bankAccountId,
      contains: rule.contains,
      accountId: rule.accountId,
      accountLabel: rule.accountLabel,
      vendorId: rule.vendorId,
      vendorName: rule.vendorName,
      memo: rule.memo,
      active: rule.active,
      forAll: rule.bankAccountId === null,
    })),
    options,
    strongCount: lines.filter((line) => line.best?.strong).length,
  };
});

async function bankFormOptions(
  ctx: DomainContext,
  head: BankAccountHead,
  payables: boolean,
): Promise<BankAccountView['options']> {
  const [customers, vendors, accounts] = await Promise.all([
    db.execute<{ id: string; name: string; code: string }>(
      sql`select id, name, code from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null order by lower(name) limit 1000`,
    ),
    db.execute<{ id: string; name: string }>(
      sql`select id, name from core.vendors where org_id = ${ctx.orgId}::uuid and archived_at is null and deleted_at is null order by lower(name) limit 1000`,
    ),
    db.execute<{
      id: string;
      number: string;
      name: string;
      type: string;
      subtype: string;
      system_key: string | null;
    }>(
      sql`select id, number, name, type, subtype, system_key from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null order by number`,
    ),
  ]);
  // Accounts a person may pick for "other money in or out": not this one, and not the ones Ledger keeps by its own documents.
  const kept = new Set(['ar', 'ap', 'undeposited', 'customer_credit', 'reimbursements']);
  return {
    customers: customers.rows.map((row) => ({ id: row.id, label: row.name })),
    vendors: (payables ? vendors.rows : []).map((row) => ({ id: row.id, label: row.name })),
    accounts: accounts.rows
      .filter(
        (row) =>
          row.id !== head.accountId &&
          !kept.has(row.system_key ?? '') &&
          !['bank', 'card'].includes(row.subtype),
      )
      .map((row) => ({ id: row.id, label: `${row.number} ${row.name}`, type: row.type })),
    otherAccounts: accounts.rows
      .filter((row) => row.id !== head.accountId && ['bank', 'card'].includes(row.subtype))
      .map((row) => ({ id: row.id, label: `${row.number} ${row.name}` })),
    feeAccountId: accounts.rows.find((row) => row.system_key === 'bank_fees')?.id ?? null,
    expenseAccounts: accounts.rows
      .filter((row) => row.type === 'expense')
      .map((row) => ({ id: row.id, label: `${row.number} ${row.name}` })),
  };
}

/** What each matched line is matched to, with a link to it. */
async function lineMatches(
  ctx: DomainContext,
  lineIds: readonly string[],
  payables: boolean,
): Promise<Map<string, LineMatchDto[]>> {
  const result = await db.execute<{
    line_id: string;
    type: MatchEntityType;
    id: string;
    amount: string;
    label: string | null;
    number: string | null;
  }>(
    sql`select m.bank_line_id as line_id, m.entity_type as type, m.entity_id as id, m.amount_cents::text as amount,
               coalesce(
                 (select coalesce(p.number, 'Payment') || case when p.kind = 'refund' then ' refund to ' else ' from ' end || c.name from ledger.payments p join core.customers c on c.id = p.customer_id
                   where m.entity_type in ('payment', 'refund') and p.org_id = m.org_id and p.id = m.entity_id),
                 (select 'Deposit of ' || string_agg(coalesce(p.number, 'a payment'), ', ' order by p.number) from ledger.payments p where m.entity_type = 'deposit' and p.org_id = m.org_id and p.deposit_id = m.entity_id),
                 (select coalesce(bp.number, 'Bill payment') || ' to ' || v.name from ledger.bill_payments bp join core.vendors v on v.id = bp.vendor_id where m.entity_type = 'bill_payment' and bp.org_id = m.org_id and bp.id = m.entity_id),
                 (select coalesce(rp.number, 'Payment') || ' paying people back' from ledger.reimbursement_payments rp where m.entity_type = 'reimbursement_payment' and rp.org_id = m.org_id and rp.id = m.entity_id),
                 (select coalesce(e.number, 'Expense') || ' at ' || coalesce(e.merchant, 'a store') from ledger.expenses e where m.entity_type = 'expense' and e.org_id = m.org_id and e.id = m.entity_id),
                 (select 'Transfer from ' || fa.name || ' to ' || ta.name from ledger.transfers t join ledger.accounts fa on fa.org_id = t.org_id and fa.id = t.from_account_id join ledger.accounts ta on ta.org_id = t.org_id and ta.id = t.to_account_id
                   where m.entity_type = 'transfer' and t.org_id = m.org_id and t.id = m.entity_id),
                 (select 'Entry ' || je.number || coalesce(': ' || je.memo, '') from ledger.journal_entries je where m.entity_type = 'journal_entry' and je.org_id = m.org_id and je.id = m.entity_id)
               ) as label,
               coalesce(
                 (select e.number from ledger.expenses e where m.entity_type = 'expense' and e.org_id = m.org_id and e.id = m.entity_id),
                 (select je.number from ledger.journal_entries je where m.entity_type = 'journal_entry' and je.org_id = m.org_id and je.id = m.entity_id)
               ) as number
          from ledger.bank_matches m
         where m.org_id = ${ctx.orgId}::uuid and m.removed_at is null and m.bank_line_id = any(${`{${lineIds.filter(isUuid).join(',')}}`}::uuid[])
         order by m.created_at`,
  );
  const out = new Map<string, LineMatchDto[]>();
  for (const row of result.rows) {
    const list = out.get(row.line_id) ?? [];
    list.push({
      type: row.type,
      label: payableLabel(payables, row.type, row.label ?? 'A record'),
      amountCents: row.amount,
      href: !payables && isPayable(row.type) ? null : hrefFor(row.type, row.id, row.number),
    });
    out.set(row.line_id, list);
  }
  return out;
}

/* ------------------------------------------------------------------ pick another */

export interface LineOptions {
  readonly line: {
    readonly id: string;
    readonly postedOn: string;
    readonly amountCents: string;
    readonly description: string;
    readonly accountKind: 'bank' | 'card';
    readonly bankAccountId: string;
  };
  readonly suggestions: readonly SuggestionDto[];
  /** Every unmatched record moving money the same way, 30 days either side, for a pick of your own. */
  readonly records: readonly {
    readonly type: MatchRecord['type'];
    readonly id: string;
    readonly label: string;
    readonly date: string;
    readonly amountCents: string;
  }[];
  readonly waiting: readonly {
    readonly id: string;
    readonly label: string;
    readonly date: string;
    readonly amountCents: string;
  }[];
  readonly feeAccountId: string | null;
  readonly expenseAccounts: readonly { readonly id: string; readonly label: string }[];
}

export const lineOptions = scoped(async function lineOptions(
  ctx: DomainContext,
  lineId: string,
): Promise<LineOptions> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(lineId)) throw notFound('That bank line');
  const payables = await seesPayables(ctx);
  const found = await db.execute<{
    id: string;
    bank_account_id: string;
    posted_on: string;
    amount: string;
    description: string;
    check_number: string | null;
    status: string;
  }>(
    sql`select id, bank_account_id, posted_on::text, amount_cents::text as amount, description, check_number, status from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and id = ${lineId}::uuid`,
  );
  const row = found.rows[0];
  if (!row) throw notFound('That bank line');
  const head = await bankAccountHead(db, ctx, row.bank_account_id);
  const amount = BigInt(row.amount);
  const line: MatchLine = {
    id: row.id,
    postedOn: row.posted_on,
    amountCents: amount,
    description: row.description,
    checkNumber: row.check_number,
    accountKind: head.kind,
  };
  const pools = await matchPools(ctx, head, row.posted_on, row.posted_on, { wide: true });
  const suggestions = suggestMatches(
    line,
    { ...pools, otherLines: pools.otherLines.filter((other) => other.id !== row.id) },
    { sets: 'always' },
  );
  const from = addDays(row.posted_on, -30);
  const to = addDays(row.posted_on, 30);
  const [records, waiting, fees] = await Promise.all([
    accountRecords(db, ctx, head, { from, to }),
    head.kind === 'bank' && amount > BigInt(0) ? waitingPayments(db, ctx, { from, to }) : Promise.resolve([]),
    db.execute<{ id: string; number: string; name: string; system_key: string | null }>(
      sql`select id, number, name, system_key from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'expense' and archived_at is null order by number`,
    ),
  ]);
  const near = (date: string) => Math.abs(Date.parse(date) - Date.parse(row.posted_on));
  return {
    line: {
      id: row.id,
      postedOn: row.posted_on,
      amountCents: row.amount,
      description: row.description,
      accountKind: head.kind,
      bankAccountId: head.id,
    },
    suggestions: suggestions.map((suggestion) => suggestionDto(suggestion, payables)),
    records: records
      .filter((record) => record.amountCents > BigInt(0) === amount > BigInt(0))
      .sort((a, b) => near(a.date) - near(b.date))
      .slice(0, 100)
      .map((record) => ({
        type: record.type,
        id: record.id,
        label: payableLabel(payables, record.type, record.label),
        date: record.date,
        amountCents: record.amountCents.toString(),
      })),
    waiting: waiting
      .sort((a, b) => near(a.date) - near(b.date))
      .slice(0, 100)
      .map((payment) => ({
        id: payment.id,
        label: payment.label,
        date: payment.date,
        amountCents: payment.amountCents.toString(),
      })),
    feeAccountId: fees.rows.find((fee) => fee.system_key === 'bank_fees')?.id ?? null,
    expenseAccounts: fees.rows.map((fee) => ({ id: fee.id, label: `${fee.number} ${fee.name}` })),
  };
});

/* ------------------------------------------------------------------ reconcile */

export interface ReconcileView {
  readonly account: BankAccountSummary;
  readonly endDate: string;
  readonly endBalanceCents: string;
  /** Where the date and balance came from: what was typed or saved, the last statement brought in, or nothing yet. */
  readonly source: 'typed' | 'saved' | 'statement' | 'none';
  readonly figures: Omit<
    ReconcileFigures,
    | 'openingCents'
    | 'clearedInCents'
    | 'clearedOutCents'
    | 'clearedCents'
    | 'differenceCents'
    | 'waitingCents'
    | 'waiting'
    | 'books'
  > & {
    readonly openingCents: string;
    readonly clearedInCents: string;
    readonly clearedOutCents: string;
    readonly clearedCents: string;
    readonly differenceCents: string;
    readonly waitingCents: string;
    readonly waiting: readonly {
      readonly id: string;
      readonly postedOn: string;
      readonly amountCents: string;
      readonly description: string;
    }[];
    /** Where this statement starts: the last finished reconciliation, or the account's starting balance. */
    readonly start: { readonly date: string | null; readonly from: 'reconciled' | 'opening' };
    /** The books vs bank check. */
    readonly books: {
      readonly bookEndCents: string;
      readonly unclearedInCents: string;
      readonly unclearedOutCents: string;
      readonly notOursCents: string;
      readonly adjustedCents: string;
      readonly differenceCents: string;
    };
    /** Ledger records no bank line has cleared by the end date (the first 30). */
    readonly uncleared: readonly {
      readonly entryId: string;
      readonly date: string;
      readonly label: string;
      readonly amountCents: string;
    }[];
    readonly unclearedCount: number;
  };
  readonly past: readonly {
    readonly id: string;
    readonly endDate: string;
    readonly endBalanceCents: string;
    readonly status: 'in_progress' | 'finished';
    readonly finishedBy: string | null;
    readonly finishedAt: string | null;
    readonly lines: number;
    readonly reopenReason: string | null;
  }[];
  readonly reconciledTo: string | null;
}

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  bill_payment: 'Bill payment',
  deposit: 'Deposit',
  payment: 'Payment from a customer',
  refund: 'Refund to a customer',
  transfer: 'Transfer',
  expense: 'Expense',
  reimbursement_payment: 'Paid back to people',
  manual: 'Journal entry',
  opening: 'Starting balance',
};

/** "Bill payment (entry JE-42)" or "Journal entry JE-3, Cash on hand". */
function unclearedLabel(row: UnclearedRecord, payables: boolean): string {
  const kind = SOURCE_LABELS[row.sourceType] ?? 'Entry';
  const number = row.number
    ? row.sourceType === 'manual'
      ? ` ${row.number}`
      : ` (entry ${row.number})`
    : '';
  return [`${kind}${number}`, !payables && isPayable(row.sourceType) ? null : row.memo]
    .filter(Boolean)
    .join(', ');
}

export const reconcileView = scoped(async function reconcileView(
  ctx: DomainContext,
  id: string,
  typed: { readonly endDate?: string | null; readonly endBalanceCents?: bigint | null } = {},
): Promise<ReconcileView> {
  const overview = await bankOverview(ctx);
  const account = overview.accounts.find((row) => row.id === id);
  if (!account) throw notFound('That bank account');
  const head = await bankAccountHead(db, ctx, id);
  const past = await db.execute<{
    id: string;
    end_date: string;
    balance: string;
    status: 'in_progress' | 'finished';
    finished_by: string | null;
    finished_at: string | null;
    lines: number;
    reopen_reason: string | null;
  }>(
    sql`select r.id, r.statement_end_date::text as end_date, r.statement_end_balance_cents::text as balance, r.status, u.name as finished_by, r.finished_at::text, cardinality(r.matched_line_ids) as lines, r.reopen_reason
          from ledger.reconciliations r left join core."user" u on u.id = r.finished_by
         where r.org_id = ${ctx.orgId}::uuid and r.bank_account_id = ${id}::uuid order by r.statement_end_date desc limit 24`,
  );
  const open = past.rows.find((row) => row.status === 'in_progress');
  let endDate: string;
  let endBalance: bigint;
  let source: ReconcileView['source'];
  if (
    typed.endDate &&
    isIsoDate(typed.endDate) &&
    typed.endBalanceCents !== null &&
    typed.endBalanceCents !== undefined
  ) {
    endDate = typed.endDate;
    endBalance = typed.endBalanceCents;
    source = 'typed';
  } else if (open) {
    endDate = open.end_date;
    endBalance = BigInt(open.balance);
    source = 'saved';
  } else if (
    account.lastStatement &&
    (!account.reconciledTo || account.lastStatement.date > account.reconciledTo)
  ) {
    endDate = account.lastStatement.date;
    endBalance = BigInt(account.lastStatement.balanceCents);
    source = 'statement';
  } else {
    endDate = overview.today;
    endBalance = BigInt(0);
    source = 'none';
  }
  const payables = await seesPayables(ctx);
  const figures = await reconcileFigures(db, ctx, head, endDate, endBalance);
  const descriptions =
    figures.waiting.length > 0
      ? new Map(
          (
            await db.execute<{ id: string; description: string }>(
              sql`select id, description from ledger.bank_lines where org_id = ${ctx.orgId}::uuid and id = any(${`{${figures.waiting.map((line) => line.id).join(',')}}`}::uuid[])`,
            )
          ).rows.map((row) => [row.id, row.description]),
        )
      : new Map<string, string>();
  return {
    account,
    endDate,
    endBalanceCents: endBalance.toString(),
    source,
    figures: {
      openingCents: figures.openingCents.toString(),
      clearedInCents: figures.clearedInCents.toString(),
      clearedOutCents: figures.clearedOutCents.toString(),
      clearedCents: figures.clearedCents.toString(),
      differenceCents: figures.differenceCents.toString(),
      clearedLineIds: figures.clearedLineIds,
      waitingCents: figures.waitingCents.toString(),
      waiting: figures.waiting.map((line) => ({
        id: line.id,
        postedOn: line.postedOn,
        amountCents: line.amountCents.toString(),
        description: descriptions.get(line.id) ?? '',
      })),
      canFinish: figures.canFinish,
      start: { date: figures.start.date, from: figures.start.from },
      books: {
        bookEndCents: figures.books!.bookEndCents.toString(),
        unclearedInCents: figures.books!.unclearedInCents.toString(),
        unclearedOutCents: figures.books!.unclearedOutCents.toString(),
        notOursCents: figures.books!.notOursCents.toString(),
        adjustedCents: figures.books!.adjustedCents.toString(),
        differenceCents: figures.books!.differenceCents.toString(),
      },
      uncleared: figures.uncleared.slice(0, 30).map((row) => ({
        entryId: row.entryId,
        date: row.date,
        label: unclearedLabel(row, payables),
        amountCents: row.amountCents.toString(),
      })),
      unclearedCount: figures.uncleared.length,
    },
    past: past.rows.map((row) => ({
      id: row.id,
      endDate: row.end_date,
      endBalanceCents: row.balance,
      status: row.status,
      finishedBy: row.finished_by,
      finishedAt: row.finished_at,
      lines: row.lines,
      reopenReason: row.reopen_reason,
    })),
    reconciledTo: account.reconciledTo,
  };
});

/* ------------------------------------------------------------------ report */

export interface UnmatchedRow {
  readonly id: string;
  readonly bankAccountId: string;
  readonly accountName: string;
  readonly postedOn: string;
  readonly amountCents: string;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly daysWaiting: number;
}

/** Lines still waiting for a match, oldest first (report `unmatched-bank`). */
export const unmatchedLines = scoped(async function unmatchedLines(
  ctx: DomainContext,
  filter: { readonly asOf?: string | null } = {},
): Promise<{
  readonly rows: readonly UnmatchedRow[];
  readonly totalInCents: string;
  readonly totalOutCents: string;
  readonly asOf: string;
}> {
  await requireRight(ctx, 'money:read');
  const asOf = filter.asOf && isIsoDate(filter.asOf) ? filter.asOf : await orgToday(ctx);
  const result = await db.execute<{
    id: string;
    bank_account_id: string;
    account: string;
    posted_on: string;
    amount: string;
    description: string;
    check_number: string | null;
    days: number;
  }>(
    sql`select l.id, l.bank_account_id, a.name as account, l.posted_on::text, l.amount_cents::text as amount, l.description, l.check_number, (${asOf}::date - l.posted_on)::int as days
          from ledger.bank_lines l join ledger.bank_accounts b on b.org_id = l.org_id and b.id = l.bank_account_id join ledger.accounts a on a.org_id = b.org_id and a.id = b.account_id
         where l.org_id = ${ctx.orgId}::uuid and l.status = 'unmatched' and l.posted_on <= ${asOf}::date
         order by l.posted_on, a.number, l.amount_cents limit 5000`,
  );
  let moneyIn = BigInt(0);
  let moneyOut = BigInt(0);
  const rows = result.rows.map((row) => {
    const cents = BigInt(row.amount);
    if (cents > BigInt(0)) moneyIn += cents;
    else moneyOut -= cents;
    return {
      id: row.id,
      bankAccountId: row.bank_account_id,
      accountName: row.account,
      postedOn: row.posted_on,
      amountCents: row.amount,
      description: row.description,
      checkNumber: row.check_number,
      daysWaiting: row.days,
    };
  });
  return { rows, totalInCents: moneyIn.toString(), totalOutCents: moneyOut.toString(), asOf };
});

/** `unmatched-bank.csv`. */
export const unmatchedLinesCsv = scoped(async function unmatchedLinesCsv(
  ctx: DomainContext,
  asOf: string | null,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const report = await unmatchedLines(ctx, { asOf });
  const csv = toCsv(
    ['account', 'date', 'description', 'check_number', 'amount', 'days_waiting'],
    report.rows.map((row) => [
      row.accountName,
      row.postedOn,
      row.description,
      row.checkNumber,
      centsToInput(row.amountCents),
      row.daysWaiting,
    ]),
  );
  return { fileName: `ledger-unmatched-bank-${ctx.orgSlug}-${report.asOf}.csv`, csv };
});

/** Every line of one account with what it is matched to (export `bank_lines.csv`). */
export const bankLinesCsv = scoped(async function bankLinesCsv(
  ctx: DomainContext,
  id: string,
): Promise<{ readonly fileName: string; readonly csv: string }> {
  const view = await bankAccountView(ctx, id, { view: 'all' });
  const csv = toCsv(
    ['date', 'description', 'check_number', 'amount', 'status', 'matched_to', 'note'],
    view.lines.map((line) => [
      line.postedOn,
      line.description,
      line.checkNumber,
      centsToInput(line.amountCents),
      line.status,
      line.matches.map((match) => match.label).join('; '),
      line.note,
    ]),
  );
  return { fileName: `ledger-bank-lines-${ctx.orgSlug}-${view.account.number}.csv`, csv };
});
