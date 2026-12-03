/**
 * The shared parts of bank matching (docs/ledger/SPEC.md 4.9, 5.6): the `ledger.bank_accounts` row
 * behind each bank or card account of the chart (made the first time it is needed), the account
 * head, and the records already in Ledger that moved money in or out of one account, with their
 * effect on it (money in positive). One query feeds the suggestions, "Pick another" and the check
 * a confirm makes, so they can never disagree.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import type { MatchRecord, WaitingPayment } from '@/lib/calc/match';
import { isUuid, type DomainContext } from './_shared';

type Executor = Transaction | typeof db;

export interface BankAccountHead {
  /** `ledger.bank_accounts.id`, the id in `/bank/[accountId]`. */
  readonly id: string;
  /** The chart account behind it. */
  readonly accountId: string;
  readonly name: string;
  readonly number: string;
  readonly kind: 'bank' | 'card';
  readonly last4: string | null;
  readonly openingBalanceCents: bigint;
  readonly openingDate: string | null;
  readonly archived: boolean;
}

/** Makes the `ledger.bank_accounts` row of every live bank and card account of the chart that has none. */
export const ensureBankAccounts = scoped(async function ensureBankAccounts(
  executor: Executor,
  ctx: DomainContext,
): Promise<void> {
  await executor.execute(
    sql`insert into ledger.bank_accounts (org_id, account_id, name, kind)
        select a.org_id, a.id, a.name, a.subtype from ledger.accounts a
         where a.org_id = ${ctx.orgId}::uuid and a.subtype in ('bank', 'card') and a.archived_at is null
           and not exists (select 1 from ledger.bank_accounts b where b.org_id = a.org_id and b.account_id = a.id)
        on conflict (org_id, account_id) do nothing`,
  );
}, 1);

const HEAD_SELECT = sql`select b.id, b.account_id, a.name, a.number, b.kind, b.last4, b.opening_balance_cents::text as opening, b.opening_date::text as opening_date,
                               (b.archived_at is not null or a.archived_at is not null) as archived
                          from ledger.bank_accounts b join ledger.accounts a on a.org_id = b.org_id and a.id = b.account_id`;

type HeadRow = {
  id: string;
  account_id: string;
  name: string;
  number: string;
  kind: 'bank' | 'card';
  last4: string | null;
  opening: string;
  opening_date: string | null;
  archived: boolean;
};

const toHead = (row: HeadRow): BankAccountHead => ({
  id: row.id,
  accountId: row.account_id,
  name: row.name,
  number: row.number,
  kind: row.kind,
  last4: row.last4,
  openingBalanceCents: BigInt(row.opening),
  openingDate: row.opening_date,
  archived: row.archived,
});

/** One bank or card account by its `ledger.bank_accounts` id. Not found when it is not this workspace's. */
export const bankAccountHead = scoped(async function bankAccountHead(
  executor: Executor,
  ctx: DomainContext,
  id: string,
): Promise<BankAccountHead> {
  if (!isUuid(id)) throw notFound('That bank account');
  const result = await executor.execute<HeadRow>(
    sql`${HEAD_SELECT} where b.org_id = ${ctx.orgId}::uuid and b.id = ${id}::uuid`,
  );
  const row = result.rows[0];
  if (!row) throw notFound('That bank account');
  return toHead(row);
}, 1);

/** Every live bank and card account of the workspace, banks first. */
export const bankAccountHeads = scoped(async function bankAccountHeads(
  executor: Executor,
  ctx: DomainContext,
): Promise<BankAccountHead[]> {
  const result = await executor.execute<HeadRow>(
    sql`${HEAD_SELECT} where b.org_id = ${ctx.orgId}::uuid and b.archived_at is null and a.archived_at is null order by b.kind, a.number`,
  );
  return result.rows.map(toHead);
}, 1);

export interface RecordRow extends MatchRecord {
  /** True when a live match already uses it (on this account, for a transfer). */
  readonly matched: boolean;
}

/**
 * The records that moved money in or out of one account, dated from `from` to `to`, with their
 * effect on it. `ids` limits it to those records (any date). Unmatched only unless `withMatched`.
 */
export const accountRecords = scoped(async function accountRecords(
  executor: Executor,
  ctx: DomainContext,
  account: Pick<BankAccountHead, 'id' | 'accountId'>,
  filter: {
    readonly from?: string | null;
    readonly to?: string | null;
    readonly ids?: readonly string[];
    readonly withMatched?: boolean;
  } = {},
): Promise<RecordRow[]> {
  const org = sql`${ctx.orgId}::uuid`;
  const acct = sql`${account.accountId}::uuid`;
  const ids = filter.ids?.filter(isUuid) ?? null;
  const idWhere = (column: SQL) => (ids ? sql`${column} = any(${`{${ids.join(',')}}`}::uuid[])` : sql`true`);
  const dateWhere = (column: SQL) =>
    ids
      ? sql`true`
      : sql`${filter.from ? sql`${column} >= ${filter.from}::date` : sql`true`} and ${filter.to ? sql`${column} <= ${filter.to}::date` : sql`true`}`;
  const result = await executor.execute<{
    type: MatchRecord['type'];
    id: string;
    date: string;
    amount: string;
    label: string;
    words: string[] | null;
    reference: string | null;
    matched: boolean;
  }>(
    sql`select 'deposit' as type, d.id, d.deposited_on::text as date, (d.total_cents - d.fee_cents)::text as amount,
               'Deposit of ' || (select count(*) from ledger.payments p where p.org_id = d.org_id and p.deposit_id = d.id) || ' payment' ||
                 case when (select count(*) from ledger.payments p where p.org_id = d.org_id and p.deposit_id = d.id) = 1 then '' else 's' end as label,
               array(select coalesce(p.number, '') from ledger.payments p where p.org_id = d.org_id and p.deposit_id = d.id
                     union all select c.name from ledger.payments p join core.customers c on c.id = p.customer_id where p.org_id = d.org_id and p.deposit_id = d.id) as words,
               null::text as reference,
               exists (select 1 from ledger.bank_matches m where m.org_id = d.org_id and m.entity_type = 'deposit' and m.entity_id = d.id and m.removed_at is null) as matched
          from ledger.deposits d
         where d.org_id = ${org} and d.bank_account_id = ${account.id}::uuid and d.voided_at is null and ${idWhere(sql`d.id`)} and ${dateWhere(sql`d.deposited_on`)}
        union all
        select case when p.kind = 'refund' then 'refund' else 'payment' end, p.id, p.received_on::text,
               (case when p.kind = 'refund' then -p.amount_cents else p.amount_cents end)::text,
               coalesce(p.number, 'Payment') || case when p.kind = 'refund' then ' refund to ' else ' from ' end || c.name,
               array[coalesce(p.number, ''), c.name, coalesce(p.reference, '')]
                 || array(select coalesce(i.number, '') from ledger.payment_applications pa join ledger.invoices i on i.org_id = pa.org_id and i.id = pa.invoice_id where pa.org_id = p.org_id and pa.payment_id = p.id),
               p.reference,
               exists (select 1 from ledger.bank_matches m where m.org_id = p.org_id and m.entity_type in ('payment', 'refund') and m.entity_id = p.id and m.removed_at is null)
          from ledger.payments p join core.customers c on c.id = p.customer_id
         where p.org_id = ${org} and p.deposit_to_account_id = ${acct} and p.voided_at is null and ${idWhere(sql`p.id`)} and ${dateWhere(sql`p.received_on`)}
        union all
        select 'bill_payment', bp.id, bp.paid_on::text, (-bp.amount_cents)::text, coalesce(bp.number, 'Bill payment') || ' to ' || v.name,
               array[coalesce(bp.number, ''), v.name, coalesce(bp.reference, '')], bp.reference,
               exists (select 1 from ledger.bank_matches m where m.org_id = bp.org_id and m.entity_type = 'bill_payment' and m.entity_id = bp.id and m.removed_at is null)
          from ledger.bill_payments bp join core.vendors v on v.id = bp.vendor_id
         where bp.org_id = ${org} and bp.account_id = ${acct} and bp.voided_at is null and ${idWhere(sql`bp.id`)} and ${dateWhere(sql`bp.paid_on`)}
        union all
        select 'reimbursement_payment', rp.id, rp.paid_on::text, (-rp.amount_cents)::text,
               coalesce(rp.number, 'Payment') || ' paying back ' || coalesce((select string_agg(distinct u.name, ', ') from ledger.expenses e join core."user" u on u.id = e.submitted_by
                                                                          where e.org_id = rp.org_id and e.reimbursement_payment_id = rp.id), 'people'),
               array[coalesce(rp.number, ''), coalesce(rp.reference, '')], rp.reference,
               exists (select 1 from ledger.bank_matches m where m.org_id = rp.org_id and m.entity_type = 'reimbursement_payment' and m.entity_id = rp.id and m.removed_at is null)
          from ledger.reimbursement_payments rp
         where rp.org_id = ${org} and rp.account_id = ${acct} and rp.voided_at is null and ${idWhere(sql`rp.id`)} and ${dateWhere(sql`rp.paid_on`)}
        union all
        select 'expense', e.id, e.spent_on::text, (-e.amount_cents)::text, coalesce(e.number, 'Expense') || ' at ' || coalesce(e.merchant, 'a store'),
               array[coalesce(e.number, ''), coalesce(e.merchant, '')], null,
               exists (select 1 from ledger.bank_matches m where m.org_id = e.org_id and m.entity_type = 'expense' and m.entity_id = e.id and m.removed_at is null)
          from ledger.expenses e
         where e.org_id = ${org} and e.kind = 'card' and e.paid_from_account_id = ${acct} and e.status = 'approved' and ${idWhere(sql`e.id`)} and ${dateWhere(sql`e.spent_on`)}
        union all
        select 'transfer', t.id, t.transferred_on::text, (case when t.to_account_id = ${acct} then t.amount_cents else -t.amount_cents end)::text,
               'Transfer ' || case when t.to_account_id = ${acct} then 'from ' || fa.name else 'to ' || ta.name end,
               array[fa.name, ta.name, coalesce(t.memo, '')], null,
               exists (select 1 from ledger.bank_matches m join ledger.bank_lines l on l.org_id = m.org_id and l.id = m.bank_line_id
                        where m.org_id = t.org_id and m.entity_type = 'transfer' and m.entity_id = t.id and m.removed_at is null and l.bank_account_id = ${account.id}::uuid)
          from ledger.transfers t join ledger.accounts fa on fa.org_id = t.org_id and fa.id = t.from_account_id join ledger.accounts ta on ta.org_id = t.org_id and ta.id = t.to_account_id
         where t.org_id = ${org} and (t.from_account_id = ${acct} or t.to_account_id = ${acct}) and t.voided_at is null and ${idWhere(sql`t.id`)} and ${dateWhere(sql`t.transferred_on`)}`,
  );
  return result.rows
    .filter((row) => filter.withMatched || !row.matched)
    .map((row) => ({
      type: row.type,
      id: row.id,
      date: row.date,
      amountCents: BigInt(row.amount),
      label: row.label,
      words: (row.words ?? []).filter((word) => word),
      reference: row.reference,
      matched: row.matched,
    }));
}, 1);

/** Payments waiting in "Payments not deposited yet", dated from `from` to `to` (or exactly `ids`). */
export const waitingPayments = scoped(async function waitingPayments(
  executor: Executor,
  ctx: DomainContext,
  filter: {
    readonly from?: string | null;
    readonly to?: string | null;
    readonly ids?: readonly string[];
  } = {},
): Promise<WaitingPayment[]> {
  const ids = filter.ids?.filter(isUuid) ?? null;
  const where = ids
    ? sql`p.id = any(${`{${ids.join(',')}}`}::uuid[])`
    : sql`${filter.from ? sql`p.received_on >= ${filter.from}::date` : sql`true`} and ${filter.to ? sql`p.received_on <= ${filter.to}::date` : sql`true`}`;
  const result = await executor.execute<{
    id: string;
    date: string;
    amount: string;
    number: string | null;
    customer: string;
    reference: string | null;
    invoices: string[] | null;
  }>(
    sql`select p.id, p.received_on::text as date, p.amount_cents::text as amount, p.number, c.name as customer, p.reference,
               array(select i.number from ledger.payment_applications pa join ledger.invoices i on i.org_id = pa.org_id and i.id = pa.invoice_id where pa.org_id = p.org_id and pa.payment_id = p.id and i.number is not null) as invoices
          from ledger.payments p join core.customers c on c.id = p.customer_id join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
         where p.org_id = ${ctx.orgId}::uuid and p.kind = 'received' and p.voided_at is null and p.deposit_id is null and a.system_key = 'undeposited' and ${where}
         order by p.received_on, p.number`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    date: row.date,
    amountCents: BigInt(row.amount),
    label: `${row.number ?? 'Payment'} from ${row.customer}`,
    words: [row.number ?? '', row.customer, row.reference ?? '', ...(row.invoices ?? [])].filter(Boolean),
  }));
}, 1);
