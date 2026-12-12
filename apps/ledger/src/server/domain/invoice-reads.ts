/**
 * Invoice screens (docs/ledger/SPEC.md 6): the list with its tabs, and one invoice with its
 * timeline, emails, entries and credits. Every read needs `money:read`; a reader without it gets
 * nothing (3.3). Overdue is derived for display, never stored. Cents are decimal strings.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import { daysBetween } from '@/lib/dates';
import type { InvoiceKind, InvoiceStatus } from '@/lib/ledger-enums';
import type { EmailAttachmentMeta } from '@/server/db/schema/receivables';
import { requireRight } from './access';
import { readInvoiceDocument, type InvoiceDocument } from './invoice-document';
import { orgToday } from './invoices';
import { findRecord } from './records';
import type { DomainContext } from './_shared';

export const INVOICE_TABS = ['open', 'drafts', 'paid', 'credit-notes', 'all'] as const;
export type InvoiceTab = (typeof INVOICE_TABS)[number];

export interface InvoiceListRow {
  readonly id: string;
  readonly kind: InvoiceKind;
  readonly number: string | null;
  readonly status: InvoiceStatus;
  readonly customerId: string;
  readonly customerName: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  /** Days past due today; null when it is not open. */
  readonly daysPastDue: number | null;
  readonly totalCents: string;
  readonly balanceCents: string;
  readonly source: string;
  readonly overdue: boolean;
}

const TAB_WHERE: Readonly<Record<InvoiceTab, SQL>> = {
  open: sql`i.kind = 'invoice' and i.status in ('sent', 'partially_paid')`,
  drafts: sql`i.status = 'draft'`,
  paid: sql`i.kind = 'invoice' and i.status = 'paid'`,
  'credit-notes': sql`i.kind = 'credit_note'`,
  all: sql`true`,
};

const TAB_ORDER: Readonly<Record<InvoiceTab, SQL>> = {
  open: sql`i.due_date nulls last, i.number`,
  drafts: sql`i.updated_at desc`,
  paid: sql`i.issue_date desc, i.number desc`,
  'credit-notes': sql`i.issue_date desc, i.created_at desc`,
  all: sql`i.issue_date desc, i.created_at desc`,
};

export interface InvoiceListFilter {
  readonly tab: InvoiceTab;
  readonly q?: string | null;
  readonly customerId?: string | null;
  readonly limit?: number;
}

export const listInvoices = scoped(async function listInvoices(
  ctx: DomainContext,
  filter: InvoiceListFilter,
): Promise<{
  readonly rows: readonly InvoiceListRow[];
  readonly counts: Readonly<Record<InvoiceTab, number>>;
  readonly today: string;
}> {
  await requireRight(ctx, 'money:read');
  const today = await orgToday(ctx);
  const q = filter.q?.trim().slice(0, 80) ?? '';
  const search = q
    ? sql`and (i.number ilike ${`%${q}%`} or c.name ilike ${`%${q}%`} or i.bill_to_name ilike ${`%${q}%`} or i.po_number ilike ${`%${q}%`})`
    : sql``;
  const customer = filter.customerId ? sql`and i.customer_id = ${filter.customerId}::uuid` : sql``;
  const result = await db.execute<{
    id: string;
    kind: InvoiceKind;
    number: string | null;
    status: InvoiceStatus;
    customer_id: string;
    customer_name: string;
    issue_date: string;
    due_date: string | null;
    total: string;
    balance: string;
    source: string;
  }>(
    sql`select i.id, i.kind, i.number, i.status, i.customer_id, coalesce(i.bill_to_name, c.name) as customer_name, i.issue_date::text, i.due_date::text, i.total_cents::text as total,
               case when i.status = 'void' then '0' else i.balance_cents::text end as balance, i.source
          from ledger.invoices i join core.customers c on c.id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and i.deleted_at is null and ${TAB_WHERE[filter.tab]} ${search} ${customer}
         order by ${filter.tab === 'open' ? sql`(i.due_date < ${today}::date) desc, ` : sql``}${TAB_ORDER[filter.tab]}
         limit ${Math.min(Math.max(filter.limit ?? 200, 1), 500)}`,
  );
  const countRows = await db.execute<{ tab: InvoiceTab; n: number }>(
    sql`select t.tab, count(i.id)::int as n
          from (values ('open'), ('drafts'), ('paid'), ('credit-notes'), ('all')) as t(tab)
          left join ledger.invoices i on i.org_id = ${ctx.orgId}::uuid and i.deleted_at is null and (
               (t.tab = 'open' and i.kind = 'invoice' and i.status in ('sent', 'partially_paid'))
            or (t.tab = 'drafts' and i.status = 'draft')
            or (t.tab = 'paid' and i.kind = 'invoice' and i.status = 'paid')
            or (t.tab = 'credit-notes' and i.kind = 'credit_note')
            or t.tab = 'all')
         group by t.tab`,
  );
  const counts = Object.fromEntries(
    INVOICE_TABS.map((tab) => [tab, countRows.rows.find((row) => row.tab === tab)?.n ?? 0]),
  ) as Record<InvoiceTab, number>;
  const rows = result.rows.map((row): InvoiceListRow => {
    const open = row.kind === 'invoice' && (row.status === 'sent' || row.status === 'partially_paid');
    const daysPastDue = open && row.due_date ? daysBetween(row.due_date, today) : null;
    return {
      id: row.id,
      kind: row.kind,
      number: row.number,
      status: row.status,
      customerId: row.customer_id,
      customerName: row.customer_name,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      daysPastDue,
      totalCents: row.total,
      balanceCents: row.balance,
      source: row.source,
      overdue: daysPastDue !== null && daysPastDue > 0,
    };
  });
  return { rows, counts, today };
});

export interface TimelineEvent {
  readonly id: string;
  readonly at: string;
  readonly verb: string;
  readonly actorName: string | null;
  readonly actorKind: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface InvoiceEmailRow {
  readonly id: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly status: 'queued' | 'sent' | 'failed';
  readonly provider: 'resend' | 'outbox' | null;
  readonly attachments: readonly EmailAttachmentMeta[];
  readonly error: string | null;
  readonly createdAt: string;
  readonly sentAt: string | null;
}

export interface InvoiceEntryRow {
  readonly id: string;
  readonly number: string;
  readonly entryDate: string;
  readonly postingSeq: number;
  readonly reverses: boolean;
  readonly totalCents: string;
}

export interface InvoiceApplicationRow {
  readonly id: string;
  /** The other document: the credit note on an invoice, the invoice on a credit note. */
  readonly otherId: string;
  readonly otherNumber: string | null;
  readonly amountCents: string;
  readonly appliedOn: string;
}

export interface InvoiceDetail {
  readonly doc: InvoiceDocument;
  readonly today: string;
  /** The workspace time zone, for the timeline. */
  readonly timeZone: string;
  readonly daysPastDue: number | null;
  readonly timeline: readonly TimelineEvent[];
  readonly emails: readonly InvoiceEmailRow[];
  readonly entries: readonly InvoiceEntryRow[];
  readonly applications: readonly InvoiceApplicationRow[];
  readonly creditNotes: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly status: InvoiceStatus;
    readonly totalCents: string;
    readonly balanceCents: string;
  }[];
  /** For a credit note: the customer's open invoices it may be applied to. */
  readonly openInvoices: readonly {
    readonly id: string;
    readonly number: string;
    readonly balanceCents: string;
  }[];
  readonly monthClosed: boolean;
  readonly linkViews: number;
}

/** One invoice by number or id (`/invoices/INV-1042`), or null when it is not in the workspace. */
export const getInvoiceDetail = scoped(async function getInvoiceDetail(
  ctx: DomainContext,
  ref: string,
): Promise<InvoiceDetail | null> {
  await requireRight(ctx, 'money:read');
  const found = await findRecord(ctx, 'invoice', ref);
  if (!found) return null;
  const doc = await readInvoiceDocument(ctx, found.id).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'NOT_FOUND') return null;
    throw error;
  });
  if (!doc) return null;
  const today = await orgToday(ctx);
  const id = doc.id;
  const zone = await db.execute<{ timezone: string }>(
    sql`select timezone from ledger.settings where org_id = ${ctx.orgId}::uuid`,
  );
  const [timeline, emails, entries, applications, credits, open, closed, views] = await Promise.all([
    db.execute<{
      id: string;
      at: string;
      verb: string;
      actor_name: string | null;
      actor_kind: string;
      before: unknown;
      after: unknown;
    }>(
      sql`select a.id, a.created_at::text as at, a.verb, u.name as actor_name, a.actor_kind, a.before, a.after
            from ledger.activity a left join core."user" u on u.id = a.actor_id
           where a.org_id = ${ctx.orgId}::uuid and a.entity_id = ${id}::uuid order by a.created_at desc limit 100`,
    ),
    db.execute<{
      id: string;
      to: string[];
      subject: string;
      status: 'queued' | 'sent' | 'failed';
      provider: 'resend' | 'outbox' | null;
      attachments: EmailAttachmentMeta[];
      error: string | null;
      created_at: string;
      sent_at: string | null;
    }>(
      sql`select id, "to", subject, status, provider, attachments, error, created_at::text, sent_at::text from ledger.emails
           where org_id = ${ctx.orgId}::uuid and entity_id = ${id}::uuid order by created_at desc`,
    ),
    db.execute<{
      id: string;
      number: string;
      entry_date: string;
      posting_seq: number;
      reverses: boolean;
      total: string;
    }>(
      sql`select e.id, e.number, e.entry_date::text, e.posting_seq, e.reverses_entry_id is not null as reverses, coalesce(sum(l.debit_cents), 0)::text as total
            from ledger.journal_entries e left join ledger.journal_lines l on l.org_id = e.org_id and l.entry_id = e.id
           where e.org_id = ${ctx.orgId}::uuid and e.source_id = ${id}::uuid and e.source_type in ('invoice', 'credit_note')
           group by e.id order by e.posting_seq`,
    ),
    db.execute<{
      id: string;
      other_id: string;
      other_number: string | null;
      amount: string;
      applied_on: string;
    }>(
      sql`select a.id, case when a.invoice_id = ${id}::uuid then a.credit_note_id else a.invoice_id end as other_id, o.number as other_number,
                 a.amount_cents::text as amount, a.applied_on::text
            from ledger.payment_applications a
            join ledger.invoices o on o.org_id = a.org_id and o.id = case when a.invoice_id = ${id}::uuid then a.credit_note_id else a.invoice_id end
           where a.org_id = ${ctx.orgId}::uuid and a.removed_at is null and a.credit_note_id is not null and (a.invoice_id = ${id}::uuid or a.credit_note_id = ${id}::uuid)
           order by a.applied_on, a.created_at`,
    ),
    db.execute<{ id: string; number: string | null; status: InvoiceStatus; total: string; balance: string }>(
      sql`select id, number, status, total_cents::text as total, balance_cents::text as balance from ledger.invoices
           where org_id = ${ctx.orgId}::uuid and credit_for_invoice_id = ${id}::uuid and deleted_at is null order by created_at`,
    ),
    doc.kind === 'credit_note'
      ? db.execute<{ id: string; number: string; balance: string }>(
          sql`select id, number, balance_cents::text as balance from ledger.invoices
               where org_id = ${ctx.orgId}::uuid and customer_id = ${doc.customer.id}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null
               order by due_date nulls last, number`,
        )
      : Promise.resolve({ rows: [] as { id: string; number: string; balance: string }[] }),
    db.execute<{ closed: boolean }>(
      sql`select exists (select 1 from ledger.periods where org_id = ${ctx.orgId}::uuid and status = 'closed' and period_month = date_trunc('month', ${doc.issueDate}::date)::date) as closed`,
    ),
    db.execute<{ n: number }>(
      sql`select count(*)::int as n from ledger.activity where org_id = ${ctx.orgId}::uuid and entity_id = ${id}::uuid and verb = 'invoice.viewed'`,
    ),
  ]);
  const open_ = doc.kind === 'invoice' && (doc.status === 'sent' || doc.status === 'partially_paid');
  return {
    doc,
    today,
    timeZone: zone.rows[0]?.timezone ?? 'UTC',
    daysPastDue: open_ && doc.dueDate ? daysBetween(doc.dueDate, today) : null,
    timeline: timeline.rows.map((row) => ({
      id: row.id,
      at: row.at,
      verb: row.verb,
      actorName: row.actor_name,
      actorKind: row.actor_kind,
      before: row.before,
      after: row.after,
    })),
    emails: emails.rows.map((row) => ({
      id: row.id,
      to: row.to,
      subject: row.subject,
      status: row.status,
      provider: row.provider,
      attachments: row.attachments ?? [],
      error: row.error,
      createdAt: row.created_at,
      sentAt: row.sent_at,
    })),
    entries: entries.rows.map((row) => ({
      id: row.id,
      number: row.number,
      entryDate: row.entry_date,
      postingSeq: row.posting_seq,
      reverses: row.reverses,
      totalCents: row.total,
    })),
    applications: applications.rows.map((row) => ({
      id: row.id,
      otherId: row.other_id,
      otherNumber: row.other_number,
      amountCents: row.amount,
      appliedOn: row.applied_on,
    })),
    creditNotes: credits.rows.map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      totalCents: row.total,
      balanceCents: row.balance,
    })),
    openInvoices: open.rows.map((row) => ({ id: row.id, number: row.number, balanceCents: row.balance })),
    monthClosed: closed.rows[0]?.closed ?? false,
    linkViews: views.rows[0]?.n ?? 0,
  };
});

/** The document behind the PDF route, for a reader with `money:read`. */
export const invoiceDocumentForReader = scoped(async function invoiceDocumentForReader(
  ctx: DomainContext,
  ref: string,
): Promise<InvoiceDocument> {
  await requireRight(ctx, 'money:read');
  const found = await findRecord(ctx, 'invoice', ref);
  if (!found) throw notFound('That invoice');
  return readInvoiceDocument(ctx, found.id);
});

/** What the editor offers: customers with their terms, tax and emails; items; rates; terms; income accounts. */
export const invoiceEditorLists = scoped(async function invoiceEditorLists(ctx: DomainContext) {
  await requireRight(ctx, 'money:read');
  const [customers, items, rates, terms, accounts] = await Promise.all([
    db.execute<{
      id: string;
      code: string;
      name: string;
      terms_id: string | null;
      default_tax_rate_id: string | null;
      tax_exempt: boolean | null;
      billing_emails: string[] | null;
    }>(
      sql`select c.id, c.code, c.name, p.terms_id, p.default_tax_rate_id, p.tax_exempt, p.billing_emails from core.customers c
            left join ledger.customer_profiles p on p.org_id = c.org_id and p.customer_id = c.id
           where c.org_id = ${ctx.orgId}::uuid and c.deleted_at is null order by (c.status <> 'Active'), lower(c.name)`,
    ),
    db.execute<{
      id: string;
      code: string;
      name: string;
      default_price: string | null;
      account_id: string;
      tax_rate_id: string | null;
      unit_label: string | null;
    }>(
      sql`select id, code, name, default_price::text, account_id, tax_rate_id, unit_label from ledger.items where org_id = ${ctx.orgId}::uuid and active and archived_at is null order by lower(code)`,
    ),
    db.execute<{ id: string; name: string; rate_millionths: number }>(
      sql`select id, name, rate_millionths from ledger.tax_rates where org_id = ${ctx.orgId}::uuid and active and archived_at is null order by lower(name)`,
    ),
    db.execute<{ id: string; name: string; is_default: boolean }>(
      sql`select id, name, is_default from ledger.terms where org_id = ${ctx.orgId}::uuid and active order by is_default desc, lower(name)`,
    ),
    db.execute<{ id: string; number: string; name: string; system_key: string | null }>(
      sql`select id, number, name, system_key from ledger.accounts where org_id = ${ctx.orgId}::uuid and type = 'revenue' and archived_at is null order by number`,
    ),
  ]);
  return {
    customers: customers.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      termsId: row.terms_id,
      defaultTaxRateId: row.default_tax_rate_id,
      taxExempt: row.tax_exempt ?? false,
      billingEmails: row.billing_emails ?? [],
    })),
    items: items.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      defaultPrice: row.default_price,
      accountId: row.account_id,
      taxRateId: row.tax_rate_id,
      unitLabel: row.unit_label,
    })),
    rates: rates.rows.map((row) => ({ id: row.id, name: row.name, rateMillionths: row.rate_millionths })),
    terms: terms.rows.map((row) => ({ id: row.id, name: row.name, isDefault: row.is_default })),
    accounts: accounts.rows.map((row) => ({
      id: row.id,
      label: `${row.number} ${row.name}`,
      isDefault: row.system_key === 'default_revenue',
    })),
  };
});
export type InvoiceEditorLists = Awaited<ReturnType<typeof invoiceEditorLists>>;
