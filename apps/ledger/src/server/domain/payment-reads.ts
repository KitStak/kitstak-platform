/**
 * Reads for money received (docs/ledger/SPEC.md 6): the Payments list with its tabs, one payment,
 * what the Record payment form offers, the Deposits tab, and the collections facts on an invoice
 * page. Every read needs `money:read`. Cents leave as decimal strings.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { PaymentMethod, DisputeStatus, PromiseStatus, WriteOffStatus } from '@/lib/ledger-enums';
import { requireRight } from './access';
import { orgToday } from './invoices';
import { findRecord } from './records';
import { isUuid, type DomainContext } from './_shared';

export const PAYMENT_TABS = ['received', 'unapplied', 'refunds', 'deposits'] as const;
export type PaymentTab = (typeof PAYMENT_TABS)[number];

export interface PaymentListRow {
  readonly id: string;
  readonly kind: 'received' | 'refund';
  readonly number: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly receivedOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly amountCents: string;
  readonly unappliedCents: string;
  readonly depositedTo: string;
  readonly deposited: boolean;
  readonly undeposited: boolean;
  readonly voided: boolean;
}

const TAB_WHERE: Readonly<Record<Exclude<PaymentTab, 'deposits'>, SQL>> = {
  received: sql`p.kind = 'received'`,
  unapplied: sql`p.kind = 'received' and p.voided_at is null and p.unapplied_cents > 0`,
  refunds: sql`p.kind = 'refund'`,
};

export const listPayments = scoped(async function listPayments(
  ctx: DomainContext,
  filter: {
    readonly tab: Exclude<PaymentTab, 'deposits'>;
    readonly q?: string | null;
    readonly customerId?: string | null;
  },
): Promise<{
  readonly rows: readonly PaymentListRow[];
  readonly counts: Readonly<Record<PaymentTab, number>>;
}> {
  await requireRight(ctx, 'money:read');
  const q = filter.q?.trim().slice(0, 80) ?? '';
  const search = q
    ? sql`and (p.number ilike ${`%${q}%`} or c.name ilike ${`%${q}%`} or p.reference ilike ${`%${q}%`})`
    : sql``;
  const customer =
    filter.customerId && isUuid(filter.customerId)
      ? sql`and p.customer_id = ${filter.customerId}::uuid`
      : sql``;
  const [rows, counts] = await Promise.all([
    db.execute<{
      id: string;
      kind: 'received' | 'refund';
      number: string | null;
      customer_id: string;
      customer_name: string;
      received_on: string;
      method: PaymentMethod;
      reference: string | null;
      amount: string;
      unapplied: string;
      account: string;
      deposit_id: string | null;
      undeposited: boolean;
      voided: boolean;
    }>(
      sql`select p.id, p.kind, p.number, p.customer_id, c.name as customer_name, p.received_on::text, p.method, p.reference, p.amount_cents::text as amount,
                 p.unapplied_cents::text as unapplied, a.name as account, p.deposit_id, a.system_key = 'undeposited' as undeposited, p.voided_at is not null as voided
            from ledger.payments p join core.customers c on c.id = p.customer_id join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
           where p.org_id = ${ctx.orgId}::uuid and ${TAB_WHERE[filter.tab]} ${search} ${customer}
           order by p.received_on desc, p.created_at desc limit 300`,
    ),
    db.execute<{ received: number; unapplied: number; refunds: number; deposits: number }>(
      sql`select count(*) filter (where kind = 'received')::int as received, count(*) filter (where kind = 'received' and voided_at is null and unapplied_cents > 0)::int as unapplied,
                 count(*) filter (where kind = 'refund')::int as refunds, (select count(*)::int from ledger.deposits d where d.org_id = ${ctx.orgId}::uuid) as deposits
            from ledger.payments where org_id = ${ctx.orgId}::uuid`,
    ),
  ]);
  const count = counts.rows[0]!;
  return {
    rows: rows.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      number: row.number,
      customerId: row.customer_id,
      customerName: row.customer_name,
      receivedOn: row.received_on,
      method: row.method,
      reference: row.reference,
      amountCents: row.amount,
      unappliedCents: row.unapplied,
      depositedTo: row.account,
      deposited: row.deposit_id !== null,
      undeposited: row.undeposited,
      voided: row.voided,
    })),
    counts: {
      received: count.received,
      unapplied: count.unapplied,
      refunds: count.refunds,
      deposits: count.deposits,
    },
  };
});

export interface DepositRow {
  readonly id: string;
  readonly depositedOn: string;
  readonly bankName: string;
  readonly totalCents: string;
  readonly feeCents: string;
  readonly payments: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly customerName: string;
    readonly amountCents: string;
  }[];
  readonly entryNumber: string | null;
  readonly memo: string | null;
  readonly voided: { readonly reason: string; readonly on: string } | null;
  readonly matched: boolean;
  readonly monthClosed: boolean;
}

/** The Deposits tab: deposits made, and payments still waiting to go to the bank. */
export const depositsView = scoped(async function depositsView(ctx: DomainContext) {
  await requireRight(ctx, 'money:read');
  const [deposits, waiting, banks, fees] = await Promise.all([
    db.execute<{
      id: string;
      deposited_on: string;
      bank: string;
      total: string;
      fee: string;
      memo: string | null;
      entry: string | null;
      void_reason: string | null;
      voided_on: string | null;
      matched: boolean;
      closed: boolean;
      payments: { id: string; number: string | null; customer: string; amount: string }[] | null;
    }>(
      sql`select d.id, d.deposited_on::text, b.name as bank, d.total_cents::text as total, d.fee_cents::text as fee, d.memo, e.number as entry,
                 d.void_reason, (d.voided_at at time zone 'UTC')::date::text as voided_on,
                 exists (select 1 from ledger.bank_matches m where m.org_id = d.org_id and m.entity_type = 'deposit' and m.entity_id = d.id and m.removed_at is null) as matched,
                 exists (select 1 from ledger.periods pe where pe.org_id = d.org_id and pe.status = 'closed' and pe.period_month = date_trunc('month', d.deposited_on)::date) as closed,
                 (select json_agg(json_build_object('id', p.id, 'number', p.number, 'customer', c.name, 'amount', p.amount_cents::text) order by p.received_on)
                    from ledger.payments p join core.customers c on c.id = p.customer_id where p.org_id = d.org_id and p.deposit_id = d.id) as payments
            from ledger.deposits d join ledger.bank_accounts b on b.org_id = d.org_id and b.id = d.bank_account_id
            left join ledger.journal_entries e on e.org_id = d.org_id and e.id = d.last_entry_id
           where d.org_id = ${ctx.orgId}::uuid order by d.deposited_on desc, d.created_at desc limit 200`,
    ),
    db.execute<{
      id: string;
      number: string | null;
      customer: string;
      received_on: string;
      method: PaymentMethod;
      reference: string | null;
      amount: string;
    }>(
      sql`select p.id, p.number, c.name as customer, p.received_on::text, p.method, p.reference, p.amount_cents::text as amount
            from ledger.payments p join core.customers c on c.id = p.customer_id join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
           where p.org_id = ${ctx.orgId}::uuid and p.kind = 'received' and p.voided_at is null and p.deposit_id is null and a.system_key = 'undeposited'
           order by p.received_on, p.number`,
    ),
    bankAccounts(ctx.orgId),
    db.execute<{ id: string; number: string; name: string; system_key: string | null }>(
      sql`select id, number, name, system_key from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'expense' and archived_at is null order by (system_key = 'bank_fees') desc nulls last, number`,
    ),
  ]);
  return {
    deposits: deposits.rows.map((row): DepositRow => ({
      id: row.id,
      depositedOn: row.deposited_on,
      bankName: row.bank,
      totalCents: row.total,
      feeCents: row.fee,
      memo: row.memo,
      entryNumber: row.entry,
      voided: row.voided_on ? { reason: row.void_reason ?? '', on: row.voided_on } : null,
      matched: row.matched,
      monthClosed: row.closed,
      payments: (row.payments ?? []).map((p) => ({
        id: p.id,
        number: p.number,
        customerName: p.customer,
        amountCents: p.amount,
      })),
    })),
    waiting: waiting.rows.map((row) => ({
      id: row.id,
      number: row.number,
      customerName: row.customer,
      receivedOn: row.received_on,
      method: row.method,
      reference: row.reference,
      amountCents: row.amount,
    })),
    banks,
    feeAccounts: fees.rows.map((row) => ({ id: row.id, label: `${row.number} ${row.name}` })),
    today: await orgToday(ctx),
  };
});

async function bankAccounts(orgId: string) {
  const result = await db.execute<{ id: string; number: string; name: string; system_key: string | null }>(
    sql`select id, number, name, system_key from ledger.accounts where org_id = ${orgId}::uuid and subtype = 'bank' and archived_at is null order by (system_key = 'default_bank') desc nulls last, number`,
  );
  return result.rows.map((row) => ({ id: row.id, label: `${row.number} ${row.name}` }));
}

export interface OpenInvoiceOption {
  readonly id: string;
  readonly number: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly totalCents: string;
  readonly balanceCents: string;
  readonly disputedCents: string;
}

/** The open invoices of one customer, oldest due first, with their open disputes. */
export const openInvoicesFor = scoped(async function openInvoicesFor(
  ctx: DomainContext,
  customerId: string,
): Promise<readonly OpenInvoiceOption[]> {
  await requireRight(ctx, 'money:read');
  if (!isUuid(customerId)) return [];
  const result = await db.execute<{
    id: string;
    number: string;
    issue_date: string;
    due_date: string | null;
    total: string;
    balance: string;
    disputed: string;
  }>(
    sql`select i.id, i.number, i.issue_date::text, i.due_date::text, i.total_cents::text as total, i.balance_cents::text as balance,
               least(i.balance_cents, coalesce((select sum(d.amount_cents) from ledger.disputes d where d.org_id = i.org_id and d.invoice_id = i.id and d.status = 'open'), 0))::text as disputed
          from ledger.invoices i
         where i.org_id = ${ctx.orgId}::uuid and i.customer_id = ${customerId}::uuid and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.deleted_at is null
         order by i.due_date nulls last, i.number`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    number: row.number,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    totalCents: row.total,
    balanceCents: row.balance,
    disputedCents: row.disputed,
  }));
});

/** What the Record payment form offers. */
export const paymentFormData = scoped(async function paymentFormData(
  ctx: DomainContext,
  customerId: string | null,
) {
  await requireRight(ctx, 'money:read');
  const [customers, undeposited, banks, invoices] = await Promise.all([
    db.execute<{ id: string; code: string; name: string; open: string; count: number }>(
      sql`select c.id, c.code, c.name,
                 coalesce((select sum(i.balance_cents) from ledger.invoices i where i.org_id = c.org_id and i.customer_id = c.id and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.deleted_at is null), 0)::text as open,
                 (select count(*)::int from ledger.invoices i where i.org_id = c.org_id and i.customer_id = c.id and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.deleted_at is null) as count
            from core.customers c where c.org_id = ${ctx.orgId}::uuid and c.deleted_at is null
           order by (select count(*) from ledger.invoices i where i.org_id = c.org_id and i.customer_id = c.id and i.status in ('sent', 'partially_paid')) = 0, lower(c.name)`,
    ),
    db.execute<{ id: string; number: string; name: string }>(
      sql`select id, number, name from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = 'undeposited'`,
    ),
    bankAccounts(ctx.orgId),
    customerId ? openInvoicesFor(ctx, customerId) : Promise.resolve([] as readonly OpenInvoiceOption[]),
  ]);
  const holding = undeposited.rows[0];
  return {
    today: await orgToday(ctx),
    customers: customers.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      openCents: row.open,
      openCount: row.count,
    })),
    depositAccounts: [
      ...(holding ? [{ id: holding.id, label: 'I still have it. I will take it to the bank later' }] : []),
      ...banks.map((bank) => ({ id: bank.id, label: `It went straight into ${bank.label}` })),
    ],
    banks,
    invoices,
  };
});
export type PaymentFormData = Awaited<ReturnType<typeof paymentFormData>>;

export interface PaymentDetail {
  readonly id: string;
  readonly kind: 'received' | 'refund';
  readonly number: string | null;
  readonly customer: { readonly id: string; readonly name: string };
  readonly receivedOn: string;
  readonly method: PaymentMethod;
  readonly reference: string | null;
  readonly memo: string | null;
  readonly amountCents: string;
  readonly unappliedCents: string;
  readonly depositedTo: string;
  readonly undeposited: boolean;
  readonly deposit: { readonly id: string; readonly depositedOn: string } | null;
  readonly refundOf: {
    readonly id: string;
    readonly number: string | null;
    readonly kind: 'payment' | 'credit_note';
  } | null;
  readonly applications: readonly {
    readonly id: string;
    readonly invoiceId: string;
    readonly invoiceNumber: string | null;
    readonly amountCents: string;
    readonly appliedOn: string;
    readonly removedAt: string | null;
    readonly monthClosed: boolean;
  }[];
  readonly refunds: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly amountCents: string;
    readonly refundedOn: string;
  }[];
  readonly entries: readonly {
    readonly id: string;
    readonly number: string;
    readonly entryDate: string;
    readonly totalCents: string;
    readonly reverses: boolean;
  }[];
  readonly openInvoices: readonly OpenInvoiceOption[];
  readonly banks: readonly { readonly id: string; readonly label: string }[];
  readonly today: string;
  readonly monthClosed: boolean;
  readonly voided: { readonly reason: string; readonly on: string } | null;
  /** A bank line is matched to it (undo that before a void). */
  readonly bankMatched: boolean;
}

/** One payment or refund by number or id. */
export const getPaymentDetail = scoped(async function getPaymentDetail(
  ctx: DomainContext,
  ref: string,
): Promise<PaymentDetail | null> {
  await requireRight(ctx, 'money:read');
  const found = await findRecord(ctx, 'payment', ref);
  if (!found) return null;
  const id = found.id;
  const head = await db.execute<{
    id: string;
    kind: 'received' | 'refund';
    number: string | null;
    customer_id: string;
    customer_name: string;
    received_on: string;
    method: PaymentMethod;
    reference: string | null;
    memo: string | null;
    amount: string;
    unapplied: string;
    account: string;
    undeposited: boolean;
    deposit_id: string | null;
    deposited_on: string | null;
    refund_of_payment_id: string | null;
    refund_of_credit_note_id: string | null;
    refund_number: string | null;
    closed: boolean;
    void_reason: string | null;
    voided_on: string | null;
    matched: boolean;
  }>(
    sql`select p.id, p.kind, p.number, p.customer_id, c.name as customer_name, p.received_on::text, p.method, p.reference, p.memo, p.amount_cents::text as amount,
               p.unapplied_cents::text as unapplied, a.name as account, a.system_key = 'undeposited' as undeposited, p.deposit_id, d.deposited_on::text,
               p.refund_of_payment_id, p.refund_of_credit_note_id, coalesce(rp.number, rc.number) as refund_number,
               exists (select 1 from ledger.periods pe where pe.org_id = p.org_id and pe.status = 'closed' and pe.period_month = date_trunc('month', p.received_on)::date) as closed,
               p.void_reason, (p.voided_at at time zone 'UTC')::date::text as voided_on,
               exists (select 1 from ledger.bank_matches m where m.org_id = p.org_id and m.entity_type in ('payment', 'refund') and m.entity_id = p.id and m.removed_at is null) as matched
          from ledger.payments p join core.customers c on c.id = p.customer_id join ledger.accounts a on a.org_id = p.org_id and a.id = p.deposit_to_account_id
          left join ledger.deposits d on d.org_id = p.org_id and d.id = p.deposit_id
          left join ledger.payments rp on rp.org_id = p.org_id and rp.id = p.refund_of_payment_id
          left join ledger.invoices rc on rc.org_id = p.org_id and rc.id = p.refund_of_credit_note_id
         where p.org_id = ${ctx.orgId}::uuid and p.id = ${id}::uuid`,
  );
  const row = head.rows[0];
  if (!row) return null;
  const [apps, refunds, entries, open, banks] = await Promise.all([
    db.execute<{
      id: string;
      invoice_id: string;
      number: string | null;
      amount: string;
      applied_on: string;
      removed_at: string | null;
      closed: boolean;
    }>(
      sql`select a.id, a.invoice_id, i.number, a.amount_cents::text as amount, a.applied_on::text, a.removed_at::text,
                 exists (select 1 from ledger.periods pe where pe.org_id = a.org_id and pe.status = 'closed' and pe.period_month = date_trunc('month', a.applied_on)::date) as closed
            from ledger.payment_applications a join ledger.invoices i on i.org_id = a.org_id and i.id = a.invoice_id
           where a.org_id = ${ctx.orgId}::uuid and a.payment_id = ${id}::uuid order by a.applied_on, a.created_at`,
    ),
    db.execute<{ id: string; number: string | null; amount: string; received_on: string }>(
      sql`select id, number, amount_cents::text as amount, received_on::text from ledger.payments where org_id = ${ctx.orgId}::uuid and refund_of_payment_id = ${id}::uuid order by received_on`,
    ),
    db.execute<{ id: string; number: string; entry_date: string; total: string; reverses: boolean }>(
      sql`select e.id, e.number, e.entry_date::text, coalesce(sum(l.debit_cents), 0)::text as total, e.reverses_entry_id is not null as reverses
            from ledger.journal_entries e left join ledger.journal_lines l on l.org_id = e.org_id and l.entry_id = e.id
           where e.org_id = ${ctx.orgId}::uuid and (e.source_id = ${id}::uuid or e.source_id in (select a.id from ledger.payment_applications a where a.org_id = ${ctx.orgId}::uuid and a.payment_id = ${id}::uuid))
           group by e.id order by e.posted_at, e.number`,
    ),
    row.kind === 'received' && !row.voided_on && BigInt(row.unapplied) > BigInt(0)
      ? openInvoicesFor(ctx, row.customer_id)
      : Promise.resolve([] as readonly OpenInvoiceOption[]),
    bankAccounts(ctx.orgId),
  ]);
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    customer: { id: row.customer_id, name: row.customer_name },
    receivedOn: row.received_on,
    method: row.method,
    reference: row.reference,
    memo: row.memo,
    amountCents: row.amount,
    unappliedCents: row.unapplied,
    depositedTo: row.account,
    undeposited: row.undeposited,
    deposit: row.deposit_id ? { id: row.deposit_id, depositedOn: row.deposited_on! } : null,
    refundOf: row.refund_of_payment_id
      ? { id: row.refund_of_payment_id, number: row.refund_number, kind: 'payment' }
      : row.refund_of_credit_note_id
        ? { id: row.refund_of_credit_note_id, number: row.refund_number, kind: 'credit_note' }
        : null,
    applications: apps.rows.map((app) => ({
      id: app.id,
      invoiceId: app.invoice_id,
      invoiceNumber: app.number,
      amountCents: app.amount,
      appliedOn: app.applied_on,
      removedAt: app.removed_at,
      monthClosed: app.closed,
    })),
    refunds: refunds.rows.map((refund) => ({
      id: refund.id,
      number: refund.number,
      amountCents: refund.amount,
      refundedOn: refund.received_on,
    })),
    entries: entries.rows.map((entry) => ({
      id: entry.id,
      number: entry.number,
      entryDate: entry.entry_date,
      totalCents: entry.total,
      reverses: entry.reverses,
    })),
    openInvoices: open,
    banks,
    today: await orgToday(ctx),
    monthClosed: row.closed,
    voided: row.voided_on ? { reason: row.void_reason ?? '', on: row.voided_on } : null,
    bankMatched: row.matched,
  };
});

export interface InvoiceCollections {
  readonly payments: readonly {
    readonly id: string;
    readonly paymentId: string;
    readonly paymentNumber: string | null;
    readonly amountCents: string;
    readonly appliedOn: string;
    readonly monthClosed: boolean;
  }[];
  readonly writeOffs: readonly {
    readonly id: string;
    readonly date: string;
    readonly amountCents: string;
    readonly reason: string;
    readonly status: WriteOffStatus;
    readonly accountName: string;
    readonly monthClosed: boolean;
  }[];
  readonly disputes: readonly {
    readonly id: string;
    readonly lineId: string;
    readonly lineDescription: string;
    readonly openedOn: string;
    readonly amountCents: string;
    readonly reason: string;
    readonly status: DisputeStatus;
    readonly creditNoteNumber: string | null;
  }[];
  readonly promises: readonly {
    readonly id: string;
    readonly promisedDate: string;
    readonly amountCents: string | null;
    readonly note: string | null;
    readonly status: PromiseStatus;
  }[];
  readonly remindersOn: boolean;
  readonly customerRemindersOn: boolean;
  readonly remindersSent: number;
  readonly writeOffLimitCents: string;
  readonly expenseAccounts: readonly { readonly id: string; readonly label: string }[];
  readonly disputedCents: string;
  readonly banks: readonly { readonly id: string; readonly label: string }[];
}

/** The collections side of one invoice: payments applied, write offs, disputes, promises, reminders. */
export const invoiceCollections = scoped(async function invoiceCollections(
  ctx: DomainContext,
  invoiceId: string,
): Promise<InvoiceCollections> {
  await requireRight(ctx, 'money:read');
  const [payments, writeOffs, disputes, promises, facts, accounts, banks] = await Promise.all([
    db.execute<{
      id: string;
      payment_id: string;
      number: string | null;
      amount: string;
      applied_on: string;
      closed: boolean;
    }>(
      sql`select a.id, a.payment_id, p.number, a.amount_cents::text as amount, a.applied_on::text,
                 exists (select 1 from ledger.periods pe where pe.org_id = a.org_id and pe.status = 'closed' and pe.period_month = date_trunc('month', a.applied_on)::date) as closed
            from ledger.payment_applications a join ledger.payments p on p.org_id = a.org_id and p.id = a.payment_id
           where a.org_id = ${ctx.orgId}::uuid and a.invoice_id = ${invoiceId}::uuid and a.removed_at is null order by a.applied_on, a.created_at`,
    ),
    db.execute<{
      id: string;
      date: string;
      amount: string;
      reason: string;
      status: WriteOffStatus;
      account: string;
      closed: boolean;
    }>(
      sql`select w.id, w.write_off_date::text as date, w.amount_cents::text as amount, w.reason, w.status, a.name as account,
                 exists (select 1 from ledger.periods pe where pe.org_id = w.org_id and pe.status = 'closed' and pe.period_month = date_trunc('month', w.write_off_date)::date) as closed
            from ledger.write_offs w join ledger.accounts a on a.org_id = w.org_id and a.id = w.account_id
           where w.org_id = ${ctx.orgId}::uuid and w.invoice_id = ${invoiceId}::uuid order by w.created_at`,
    ),
    db.execute<{
      id: string;
      line_id: string;
      description: string;
      opened_on: string;
      amount: string;
      reason: string;
      status: DisputeStatus;
      credit: string | null;
    }>(
      sql`select d.id, d.invoice_line_id as line_id, l.description, d.opened_on::text, d.amount_cents::text as amount, d.reason, d.status, n.number as credit
            from ledger.disputes d join ledger.invoice_lines l on l.org_id = d.org_id and l.id = d.invoice_line_id
            left join ledger.invoices n on n.org_id = d.org_id and n.id = d.credit_note_id
           where d.org_id = ${ctx.orgId}::uuid and d.invoice_id = ${invoiceId}::uuid order by (d.status = 'open') desc, d.created_at desc`,
    ),
    db.execute<{
      id: string;
      promised_date: string;
      amount: string | null;
      note: string | null;
      status: PromiseStatus;
    }>(
      sql`select id, promised_date::text, amount_cents::text as amount, note, status from ledger.promises
           where org_id = ${ctx.orgId}::uuid and ${invoiceId}::uuid = any(invoice_ids) order by created_at desc limit 10`,
    ),
    db.execute<{ on: boolean; customer_on: boolean | null; sent: number; limit: string }>(
      sql`select i.reminders_enabled as on, p.reminders_enabled as customer_on,
                 (select count(*)::int from ledger.activity a where a.org_id = i.org_id and a.entity_type = 'invoice' and a.entity_id = i.id and a.verb = 'reminder.sent') as sent,
                 (select write_off_limit_cents::text from ledger.settings s where s.org_id = i.org_id) as limit
            from ledger.invoices i left join ledger.customer_profiles p on p.org_id = i.org_id and p.customer_id = i.customer_id
           where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid`,
    ),
    db.execute<{ id: string; number: string; name: string }>(
      sql`select id, number, name from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'expense' and archived_at is null order by (system_key = 'bad_debt') desc nulls last, number`,
    ),
    bankAccounts(ctx.orgId),
  ]);
  const fact = facts.rows[0];
  const openDisputed = disputes.rows
    .filter((row) => row.status === 'open')
    .reduce((sum, row) => sum + BigInt(row.amount), BigInt(0));
  return {
    payments: payments.rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      paymentNumber: row.number,
      amountCents: row.amount,
      appliedOn: row.applied_on,
      monthClosed: row.closed,
    })),
    writeOffs: writeOffs.rows.map((row) => ({
      id: row.id,
      date: row.date,
      amountCents: row.amount,
      reason: row.reason,
      status: row.status,
      accountName: row.account,
      monthClosed: row.closed,
    })),
    disputes: disputes.rows.map((row) => ({
      id: row.id,
      lineId: row.line_id,
      lineDescription: row.description,
      openedOn: row.opened_on,
      amountCents: row.amount,
      reason: row.reason,
      status: row.status,
      creditNoteNumber: row.credit,
    })),
    promises: promises.rows.map((row) => ({
      id: row.id,
      promisedDate: row.promised_date,
      amountCents: row.amount,
      note: row.note,
      status: row.status,
    })),
    remindersOn: fact?.on ?? true,
    customerRemindersOn: fact?.customer_on ?? true,
    remindersSent: fact?.sent ?? 0,
    writeOffLimitCents: fact?.limit ?? '50000',
    expenseAccounts: accounts.rows.map((row) => ({ id: row.id, label: `${row.number} ${row.name}` })),
    disputedCents: openDisputed.toString(),
    banks,
  };
});
