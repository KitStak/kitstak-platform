/**
 * Ledger rows to provider neutral `SyncDoc`s (docs/ledger/SPEC.md 8.1), one builder per local type.
 * Returns null when the record is not there or has not posted (a draft is never sent).
 *
 * Records that QuickBooks has no document for go as a journal entry built from the record's own
 * journal lines, netted per account, customer and vendor over every entry it posted (its first post,
 * a reversal and a re post): refunds, payments to people, reimbursements, accruals, their reversals,
 * manual and payroll entries. A record whose entries net to nothing has been undone and reads void.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import type { CostLineDoc, DocType, JournalLineDoc, Link, SaleLine, SyncDoc, TaxLine } from './types';

const B = (value: string | number | bigint | null | undefined): bigint => BigInt(value ?? 0);
const ZERO = BigInt(0);

async function systemAccount(ex: Executor, orgId: string, key: string): Promise<string> {
  const found = await ex.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${orgId}::uuid and system_key = ${key} limit 1`,
  );
  return found.rows[0]!.id;
}

/**
 * A manual or payroll entry posted by hand has no source record: its own entry id stands in, and
 * its reversal (also an entry of its own) is sent as its own journal entry.
 */
async function journalLines(
  ex: Executor,
  orgId: string,
  sourceType: string,
  sourceId: string,
): Promise<{ date: string | null; number: string | null; memo: string | null; lines: JournalLineDoc[] }> {
  const own = await ex.execute(
    sql`select 1 from ledger.journal_entries where org_id = ${orgId}::uuid and source_type = ${sourceType} and source_id = ${sourceId}::uuid limit 1`,
  );
  const match =
    own.rows.length > 0
      ? sql`e.source_type = ${sourceType} and e.source_id = ${sourceId}::uuid`
      : sql`e.id = ${sourceId}::uuid and e.source_type = ${sourceType} and e.source_id is null`;
  const head = await ex.execute<{ entry_date: string; number: string; memo: string | null }>(
    sql`select e.entry_date::text, e.number, e.memo from ledger.journal_entries e where e.org_id = ${orgId}::uuid and ${match} order by e.posting_seq limit 1`,
  );
  const rows = await ex.execute<{
    account_id: string;
    customer_id: string | null;
    vendor_id: string | null;
    net: string;
  }>(
    sql`select l.account_id, l.customer_id, l.vendor_id, sum(l.debit_cents - l.credit_cents)::text as net
          from ledger.journal_lines l join ledger.journal_entries e on e.id = l.entry_id and e.org_id = l.org_id
         where e.org_id = ${orgId}::uuid and ${match}
         group by l.account_id, l.customer_id, l.vendor_id
        having sum(l.debit_cents - l.credit_cents) <> 0
         order by sum(l.debit_cents - l.credit_cents) desc, l.account_id`,
  );
  const lines = rows.rows.map((row) => {
    const net = B(row.net);
    return {
      accountId: row.account_id,
      debitCents: net > ZERO ? net : ZERO,
      creditCents: net < ZERO ? -net : ZERO,
      customerId: row.customer_id,
      vendorId: row.vendor_id,
      memo: null,
    };
  });
  const h = head.rows[0];
  return { date: h?.entry_date ?? null, number: h?.number ?? null, memo: h?.memo ?? null, lines };
}

async function journalDoc(
  ex: Executor,
  orgId: string,
  localType: DocType,
  localId: string,
  label: string | null,
  memo: string | null,
): Promise<SyncDoc | null> {
  const j = await journalLines(ex, orgId, localType, localId);
  if (!j.date) return null;
  return {
    kind: 'journal',
    localType,
    localId,
    date: j.date,
    label: label ?? j.number ?? 'Entry',
    memo: memo ?? j.memo,
    voided: j.lines.length === 0,
    lines: j.lines,
  };
}

async function saleDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    kind: 'invoice' | 'credit_note';
    number: string | null;
    status: string;
    customer_id: string;
    issue_date: string;
    due_date: string | null;
    terms_id: string | null;
    po_number: string | null;
    memo: string | null;
    total: string;
  }>(
    sql`select kind, number, status, customer_id, issue_date::text, due_date::text, terms_id, po_number, memo, total_cents::text as total
          from ledger.invoices where org_id = ${orgId}::uuid and id = ${id}::uuid and deleted_at is null`,
  );
  const h = head.rows[0];
  if (!h || h.status === 'draft' || !h.number) return null;
  const lines = await ex.execute<{
    item_id: string | null;
    account_id: string;
    description: string | null;
    quantity: string | null;
    unit_price: string | null;
    amount: string;
    tax_rate_id: string | null;
    tax: string;
    rate_name: string | null;
    rate_account: string | null;
    service_date: string | null;
  }>(
    sql`select l.item_id, l.account_id, l.description, l.quantity::text, l.unit_price::text, l.amount_cents::text as amount, l.tax_rate_id, l.tax_cents::text as tax,
               r.name as rate_name, r.account_id as rate_account, l.service_date::text
          from ledger.invoice_lines l left join ledger.tax_rates r on r.id = l.tax_rate_id and r.org_id = l.org_id
         where l.org_id = ${orgId}::uuid and l.invoice_id = ${id}::uuid order by l.position`,
  );
  const salesTax = lines.rows.some((row) => row.tax_rate_id && !row.rate_account)
    ? await systemAccount(ex, orgId, 'sales_tax')
    : null;
  const taxes = new Map<string, TaxLine>();
  const saleLines: SaleLine[] = [];
  for (const row of lines.rows) {
    saleLines.push({
      itemId: row.item_id,
      accountId: row.account_id,
      description: row.description,
      quantity: row.quantity,
      unitPrice: row.unit_price,
      amountCents: B(row.amount),
      serviceDate: row.service_date,
    });
    if (row.tax_rate_id && B(row.tax) !== ZERO) {
      const found = taxes.get(row.tax_rate_id);
      taxes.set(row.tax_rate_id, {
        taxRateId: row.tax_rate_id,
        rateName: row.rate_name ?? 'Sales tax',
        accountId: row.rate_account ?? salesTax!,
        amountCents: (found?.amountCents ?? ZERO) + B(row.tax),
      });
    }
  }
  return {
    kind: 'sale',
    localType: h.kind,
    localId: id,
    date: h.issue_date,
    label: h.number,
    number: h.number,
    memo: h.memo,
    voided: h.status === 'void',
    customerId: h.customer_id,
    dueDate: h.due_date,
    termsId: h.terms_id,
    poNumber: h.po_number,
    lines: saleLines,
    taxLines: [...taxes.values()],
    totalCents: B(h.total),
  };
}

async function paymentDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    kind: string;
    number: string;
    customer_id: string;
    received_on: string;
    amount: string;
    deposit_to_account_id: string | null;
    reference: string | null;
    memo: string | null;
    voided: boolean;
  }>(
    sql`select kind, number, customer_id, received_on::text, amount_cents::text as amount, deposit_to_account_id, reference, memo, voided_at is not null as voided from ledger.payments where org_id = ${orgId}::uuid and id = ${id}::uuid`,
  );
  const h = head.rows[0];
  if (!h || h.kind !== 'received') return null;
  const apps = await ex.execute<{ invoice_id: string; amount: string }>(
    sql`select invoice_id, sum(amount_cents)::text as amount from ledger.payment_applications where org_id = ${orgId}::uuid and payment_id = ${id}::uuid ${h.voided ? sql`` : sql`and removed_at is null`} group by invoice_id order by invoice_id`,
  );
  const posted = await ex.execute(
    sql`select 1 from ledger.journal_entries where org_id = ${orgId}::uuid and source_type = 'payment' and source_id = ${id}::uuid limit 1`,
  );
  if (posted.rows.length === 0) return null;
  return {
    kind: 'customer_payment',
    localType: 'payment',
    localId: id,
    date: h.received_on,
    label: h.number,
    memo: h.memo,
    voided: h.voided,
    customerId: h.customer_id,
    amountCents: B(h.amount),
    depositAccountId: h.deposit_to_account_id,
    reference: h.reference,
    links: apps.rows.map((row): Link => ({
      target: { localType: 'invoice', localId: row.invoice_id },
      amountCents: B(row.amount),
    })),
  };
}

async function creditApplicationDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const found = await ex.execute<{
    credit_note_id: string | null;
    invoice_id: string;
    amount: string;
    applied_on: string;
    removed: boolean;
    customer_id: string;
    note_number: string | null;
  }>(
    sql`select a.credit_note_id, a.invoice_id, a.amount_cents::text as amount, a.applied_on::text, a.removed_at is not null as removed, n.customer_id, n.number as note_number
          from ledger.payment_applications a join ledger.invoices n on n.id = a.credit_note_id and n.org_id = a.org_id
         where a.org_id = ${orgId}::uuid and a.id = ${id}::uuid`,
  );
  const a = found.rows[0];
  if (!a || !a.credit_note_id) return null;
  const amount = B(a.amount);
  return {
    kind: 'customer_payment',
    localType: 'credit_application',
    localId: id,
    date: a.applied_on,
    label: `${a.note_number ?? 'Credit note'} applied`,
    memo: null,
    voided: a.removed,
    customerId: a.customer_id,
    amountCents: ZERO,
    depositAccountId: null,
    reference: null,
    links: [
      { target: { localType: 'invoice', localId: a.invoice_id }, amountCents: amount },
      { target: { localType: 'credit_note', localId: a.credit_note_id }, amountCents: amount },
    ],
  };
}

async function depositDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    bank_account_id: string;
    deposited_on: string;
    fee: string;
    fee_account_id: string | null;
    memo: string | null;
    entry_number: string | null;
    voided: boolean;
  }>(
    sql`select d.voided_at is not null as voided, d.bank_account_id, d.deposited_on::text, d.fee_cents::text as fee, d.fee_account_id, d.memo, e.number as entry_number
          from ledger.deposits d left join ledger.journal_entries e on e.id = d.last_entry_id and e.org_id = d.org_id
         where d.org_id = ${orgId}::uuid and d.id = ${id}::uuid`,
  );
  const h = head.rows[0];
  if (!h) return null;
  // The bank account of a deposit is a chart account (as on every posting); older rows may hold a bank_accounts id.
  const bank = await ex.execute<{ account_id: string }>(
    sql`select coalesce((select b.account_id from ledger.bank_accounts b where b.org_id = ${orgId}::uuid and b.id = ${h.bank_account_id}::uuid), ${h.bank_account_id}::uuid) as account_id`,
  );
  const payments = await ex.execute<{ id: string; amount: string }>(
    sql`select id, amount_cents::text as amount from ledger.payments where org_id = ${orgId}::uuid and deposit_id = ${id}::uuid order by received_on, number`,
  );
  const fee = B(h.fee);
  const feeAccount = fee > ZERO ? (h.fee_account_id ?? (await systemAccount(ex, orgId, 'bank_fees'))) : null;
  return {
    kind: 'deposit',
    localType: 'deposit',
    localId: id,
    date: h.deposited_on,
    label: h.entry_number ? `Deposit ${h.entry_number}` : 'Deposit',
    memo: h.memo,
    voided: h.voided,
    bankAccountId: bank.rows[0]!.account_id,
    payments: payments.rows.map((row) => ({
      target: { localType: 'payment', localId: row.id },
      amountCents: B(row.amount),
    })),
    fees: feeAccount ? [{ accountId: feeAccount, amountCents: fee }] : [],
  };
}

async function writeOffDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const found = await ex.execute<{
    invoice_id: string;
    date: string;
    amount: string;
    account_id: string | null;
    reason: string | null;
    status: string;
    customer_id: string;
    number: string | null;
  }>(
    sql`select w.invoice_id, w.write_off_date::text as date, w.amount_cents::text as amount, w.account_id, w.reason, w.status, i.customer_id, i.number
          from ledger.write_offs w join ledger.invoices i on i.id = w.invoice_id and i.org_id = w.org_id
         where w.org_id = ${orgId}::uuid and w.id = ${id}::uuid`,
  );
  const w = found.rows[0];
  if (!w || w.status === 'waiting_approval') return null;
  return {
    kind: 'write_off',
    localType: 'write_off',
    localId: id,
    date: w.date,
    label: `WO ${w.number ?? ''}`.trim(),
    memo: w.reason,
    voided: w.status === 'reversed',
    customerId: w.customer_id,
    accountId: w.account_id ?? (await systemAccount(ex, orgId, 'bad_debt')),
    amountCents: B(w.amount),
    invoice: { localType: 'invoice', localId: w.invoice_id },
  };
}

async function billDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    kind: 'bill' | 'vendor_credit';
    number: string | null;
    vendor_ref: string | null;
    status: string;
    vendor_id: string;
    bill_date: string;
    due_date: string | null;
    terms_id: string | null;
    memo: string | null;
    total: string;
    posted: boolean;
  }>(
    sql`select kind, number, vendor_ref, status, vendor_id, bill_date::text, due_date::text, terms_id, memo, total_cents::text as total, last_entry_id is not null as posted
          from ledger.bills where org_id = ${orgId}::uuid and id = ${id}::uuid and deleted_at is null`,
  );
  const h = head.rows[0];
  if (!h || h.status === 'draft' || !h.posted || !h.number) return null;
  const lines = await ex.execute<{
    account_id: string;
    amount: string;
    description: string | null;
    customer_id: string | null;
  }>(
    sql`select account_id, amount_cents::text as amount, description, customer_id from ledger.bill_lines where org_id = ${orgId}::uuid and bill_id = ${id}::uuid order by position`,
  );
  return {
    kind: 'vendor_doc',
    localType: h.kind,
    localId: id,
    date: h.bill_date,
    label: h.number,
    number: h.vendor_ref?.trim() ? h.vendor_ref.trim() : h.number,
    memo: h.memo,
    voided: h.status === 'void',
    vendorId: h.vendor_id,
    dueDate: h.due_date,
    termsId: h.terms_id,
    lines: lines.rows.map((row): CostLineDoc => ({
      accountId: row.account_id,
      amountCents: B(row.amount),
      description: row.description,
      customerId: row.customer_id,
    })),
    totalCents: B(h.total),
  };
}

async function billPaymentDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    number: string;
    vendor_id: string;
    paid_on: string;
    account_id: string;
    reference: string | null;
    amount: string;
    memo: string | null;
    voided: boolean;
    subtype: string;
  }>(
    sql`select p.number, p.vendor_id, p.paid_on::text, p.account_id, p.reference, p.amount_cents::text as amount, p.memo, p.voided_at is not null as voided, a.subtype
          from ledger.bill_payments p join ledger.accounts a on a.id = p.account_id and a.org_id = p.org_id
         where p.org_id = ${orgId}::uuid and p.id = ${id}::uuid`,
  );
  const h = head.rows[0];
  if (!h) return null;
  const apps = await ex.execute<{ bill_id: string; amount: string }>(
    sql`select bill_id, sum(amount_cents)::text as amount from ledger.bill_payment_applications where org_id = ${orgId}::uuid and bill_payment_id = ${id}::uuid ${h.voided ? sql`` : sql`and removed_at is null`} group by bill_id order by bill_id`,
  );
  return {
    kind: 'vendor_payment',
    localType: 'bill_payment',
    localId: id,
    date: h.paid_on,
    label: h.number,
    memo: h.memo,
    voided: h.voided,
    vendorId: h.vendor_id,
    fromAccountId: h.account_id,
    payType: h.subtype === 'card' ? 'card' : 'check',
    amountCents: B(h.amount),
    reference: h.reference,
    links: apps.rows.map((row) => ({
      target: { localType: 'bill', localId: row.bill_id },
      amountCents: B(row.amount),
    })),
  };
}

async function vendorCreditApplicationDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const found = await ex.execute<{
    vendor_credit_id: string | null;
    bill_id: string;
    amount: string;
    applied_on: string;
    removed: boolean;
    vendor_id: string;
    number: string | null;
  }>(
    sql`select a.vendor_credit_id, a.bill_id, a.amount_cents::text as amount, a.applied_on::text, a.removed_at is not null as removed, c.vendor_id, c.number
          from ledger.bill_payment_applications a join ledger.bills c on c.id = a.vendor_credit_id and c.org_id = a.org_id
         where a.org_id = ${orgId}::uuid and a.id = ${id}::uuid`,
  );
  const a = found.rows[0];
  if (!a || !a.vendor_credit_id) return null;
  const amount = B(a.amount);
  return {
    kind: 'vendor_payment',
    localType: 'vendor_credit_application',
    localId: id,
    date: a.applied_on,
    label: `${a.number ?? 'Vendor credit'} applied`,
    memo: null,
    voided: a.removed,
    vendorId: a.vendor_id,
    fromAccountId: null,
    payType: 'check',
    amountCents: ZERO,
    reference: null,
    links: [
      { target: { localType: 'bill', localId: a.bill_id }, amountCents: amount },
      { target: { localType: 'vendor_credit', localId: a.vendor_credit_id }, amountCents: amount },
    ],
  };
}

async function expenseDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const head = await ex.execute<{
    number: string | null;
    kind: string;
    status: string;
    spent_on: string;
    paid_from_account_id: string | null;
    merchant: string | null;
    amount: string;
    memo: string | null;
    subtype: string | null;
    posted: boolean;
  }>(
    sql`select x.number, x.kind, x.status, x.spent_on::text, x.paid_from_account_id, x.merchant, x.amount_cents::text as amount, x.memo, a.subtype, x.last_entry_id is not null as posted
          from ledger.expenses x left join ledger.accounts a on a.id = x.paid_from_account_id and a.org_id = x.org_id
         where x.org_id = ${orgId}::uuid and x.id = ${id}::uuid and x.deleted_at is null`,
  );
  const h = head.rows[0];
  if (!h || !h.posted || h.kind !== 'card' || !h.paid_from_account_id) return null;
  const lines = await ex.execute<{
    account_id: string;
    amount: string;
    memo: string | null;
    customer_id: string | null;
  }>(
    sql`select account_id, amount_cents::text as amount, memo, customer_id from ledger.expense_lines where org_id = ${orgId}::uuid and expense_id = ${id}::uuid order by position`,
  );
  return {
    kind: 'purchase',
    localType: 'expense',
    localId: id,
    date: h.spent_on,
    label: h.number ?? 'Expense',
    memo: h.memo,
    voided: h.status === 'void',
    fromAccountId: h.paid_from_account_id,
    payType: h.subtype === 'card' ? 'card' : 'cash',
    payee: h.merchant,
    lines: lines.rows.map((row) => ({
      accountId: row.account_id,
      amountCents: B(row.amount),
      description: row.memo ?? h.merchant,
      customerId: row.customer_id,
    })),
    totalCents: B(h.amount),
  };
}

async function transferDoc(ex: Executor, orgId: string, id: string): Promise<SyncDoc | null> {
  const found = await ex.execute<{
    from_account_id: string;
    to_account_id: string;
    transferred_on: string;
    amount: string;
    memo: string | null;
    voided: boolean;
  }>(
    sql`select from_account_id, to_account_id, transferred_on::text, amount_cents::text as amount, memo, voided_at is not null as voided from ledger.transfers where org_id = ${orgId}::uuid and id = ${id}::uuid`,
  );
  const t = found.rows[0];
  if (!t) return null;
  return {
    kind: 'transfer',
    localType: 'transfer',
    localId: id,
    date: t.transferred_on,
    label: 'Transfer',
    memo: t.memo,
    voided: t.voided,
    fromAccountId: t.from_account_id,
    toAccountId: t.to_account_id,
    amountCents: B(t.amount),
  };
}

async function labelOf(
  ex: Executor,
  orgId: string,
  table: 'payments' | 'reimbursement_payments' | 'expenses',
  id: string,
): Promise<string | null> {
  const found = await ex.execute<{ number: string | null }>(
    sql`select number from ledger.${sql.raw(table)} where org_id = ${orgId}::uuid and id = ${id}::uuid`,
  );
  return found.rows[0]?.number ?? null;
}

/** The `SyncDoc` of one Ledger record, or null when there is nothing to send. */
export const buildSyncDoc = scoped(async function buildSyncDoc(
  ex: Executor,
  ctx: Pick<DomainContext, 'orgId'>,
  localType: DocType,
  localId: string,
): Promise<SyncDoc | null> {
  const org = ctx.orgId;
  switch (localType) {
    case 'invoice':
    case 'credit_note':
      return saleDoc(ex, org, localId);
    case 'payment':
      return paymentDoc(ex, org, localId);
    case 'credit_application':
      return creditApplicationDoc(ex, org, localId);
    case 'deposit':
      return depositDoc(ex, org, localId);
    case 'write_off':
      return writeOffDoc(ex, org, localId);
    case 'bill':
    case 'vendor_credit':
      return billDoc(ex, org, localId);
    case 'bill_payment':
      return billPaymentDoc(ex, org, localId);
    case 'vendor_credit_application':
      return vendorCreditApplicationDoc(ex, org, localId);
    case 'expense':
      return expenseDoc(ex, org, localId);
    case 'transfer':
      return transferDoc(ex, org, localId);
    case 'refund':
      return journalDoc(ex, org, localType, localId, await labelOf(ex, org, 'payments', localId), 'Refund');
    case 'reimbursement':
      return journalDoc(
        ex,
        org,
        localType,
        localId,
        await labelOf(ex, org, 'expenses', localId),
        'Expense paid with own money',
      );
    case 'reimbursement_payment':
      return journalDoc(
        ex,
        org,
        localType,
        localId,
        await labelOf(ex, org, 'reimbursement_payments', localId),
        'Paid people back',
      );
    case 'accrual':
    case 'accrual_reversal':
    case 'manual':
    case 'payroll':
      return journalDoc(ex, org, localType, localId, null, null);
  }
}, 1);

/** Item accounts, for choosing the item a sale line goes on. */
export const itemAccounts = scoped(async function itemAccounts(
  ex: Executor,
  ctx: Pick<DomainContext, 'orgId'>,
): Promise<Map<string, string>> {
  const rows = await ex.execute<{ id: string; account_id: string }>(
    sql`select id, account_id from ledger.items where org_id = ${ctx.orgId}::uuid`,
  );
  return new Map(rows.rows.map((row) => [row.id, row.account_id]));
}, 1);
