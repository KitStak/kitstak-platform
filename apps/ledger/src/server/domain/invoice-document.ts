/**
 * One invoice or credit note as a plain document: the stored header, lines, tax by rate, the shop
 * and the customer. The PDF, the public view page and the email all render from this, so the same
 * rows always give the same paper (docs/ledger/SPEC.md 4.5.8). Cents are decimal strings.
 * Rights are the caller's job: the detail page checks `money:read`, the public page the link.
 */
import 'server-only';
import { discountFromRef, discountWords, type DiscountKind } from '@/lib/calc/discount';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import { quantityTimesPriceMatches, taxByRate } from '@/lib/calc/invoice-math';
import type { InvoiceKind, InvoiceStatus } from '@/lib/ledger-enums';
import { isUuid, type DomainContext } from './_shared';
import type { PostalAddress } from './customers';

export interface DocumentLine {
  readonly id: string;
  readonly position: number;
  readonly itemId: string | null;
  readonly itemCode: string | null;
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly amountCents: string;
  readonly accountId: string;
  readonly accountLabel: string;
  readonly taxRateId: string | null;
  readonly taxRateName: string | null;
  readonly rateMillionths: number | null;
  readonly taxCents: string;
  readonly serviceDate: string | null;
  /** True when quantity times price is the amount, so quantity and price may be printed. */
  readonly showQuantity: boolean;
  /** An open dispute on this line (4.6.4): the PDF and the view page mark it "In dispute". */
  readonly inDispute: boolean;
}

export interface InvoiceDocument {
  readonly id: string;
  readonly orgId: string;
  readonly kind: InvoiceKind;
  readonly number: string | null;
  readonly status: InvoiceStatus;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly termsId: string | null;
  readonly termsName: string | null;
  readonly poNumber: string | null;
  readonly memo: string | null;
  readonly internalNote: string | null;
  readonly currency: string;
  readonly subtotalCents: string;
  readonly taxCents: string;
  readonly totalCents: string;
  readonly appliedCents: string;
  readonly creditedCents: string;
  readonly writtenOffCents: string;
  readonly balanceCents: string;
  readonly sentAt: string | null;
  readonly sendCount: number;
  readonly voidReason: string | null;
  readonly creditForInvoiceId: string | null;
  readonly creditForNumber: string | null;
  readonly recurringInvoiceId: string | null;
  readonly source: string;
  /**
   * What a sibling app changed under this document and nobody marked handled yet (a WMS bill that
   * changed after sending, or the bill a draft waits for), else null.
   */
  readonly sourceFlag?: string | null;
  readonly version: number;
  readonly lastEntryId: string | null;
  /**
   * Who the paper is made out to. Code, name, contact and address are the copy taken when it was
   * sent or issued (AF-32), so editing the customer later never rewrites a sent invoice; a draft,
   * and a row issued before the copy existed, read the customer as it is now.
   */
  readonly customer: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly billingContactName: string | null;
    /** The customer's invoice emails today: where Resend and reminders go. */
    readonly billingEmails: readonly string[];
    readonly billingAddress: PostalAddress | null;
    /** The invoice emails when it was sent or issued; null on a draft or a row with no copy. */
    readonly sentTo: readonly string[] | null;
    /** The customer as it is now, for mail sent now (Resend greets today's contact, not the paper's). */
    readonly current: { readonly name: string; readonly billingContactName: string | null };
  };
  readonly shop: {
    readonly name: string;
    readonly address: PostalAddress | null;
    readonly remitText: string | null;
    readonly footer: boolean;
    readonly logo: { readonly contentType: string; readonly data: Uint8Array } | null;
  };
  /** The item lines; discount lines are summed into `discount` instead. */
  readonly lines: readonly DocumentLine[];
  /** The discount row under the subtotal, or null. `itemsSubtotalCents` is the subtotal before it. */
  readonly discount: {
    readonly label: string;
    readonly kind: DiscountKind;
    readonly value: string;
    readonly amountCents: string;
    readonly itemsSubtotalCents: string;
  } | null;
  readonly taxByRate: readonly {
    readonly taxRateId: string;
    readonly name: string;
    readonly rateMillionths: number;
    readonly baseCents: string;
    readonly taxCents: string;
  }[];
  /** Set when this paper is an estimate (estimates.ts): printed as an estimate, with no balance and no way to pay. */
  readonly estimate?: { readonly expiresOn: string | null } | null;
}

type HeadRow = {
  id: string;
  org_id: string;
  kind: InvoiceKind;
  number: string | null;
  status: InvoiceStatus;
  issue_date: string;
  due_date: string | null;
  terms_id: string | null;
  terms_name: string | null;
  po_number: string | null;
  memo: string | null;
  internal_note: string | null;
  currency: string;
  subtotal_cents: string;
  tax_cents: string;
  total_cents: string;
  applied_cents: string;
  credited_cents: string;
  written_off_cents: string;
  balance_cents: string;
  sent_at: string | null;
  send_count: number;
  void_reason: string | null;
  credit_for_invoice_id: string | null;
  credit_for_number: string | null;
  recurring_invoice_id: string | null;
  source: string;
  source_flag: string | null;
  version: number;
  last_entry_id: string | null;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  billing_contact_name: string | null;
  billing_emails: string[] | null;
  billing_address: PostalAddress | null;
  sent_to: string[] | null;
  current_name: string;
  current_contact: string | null;
  company_name: string | null;
  org_name: string;
  company_address: PostalAddress | null;
  remit_text: string | null;
  pdf_footer_enabled: boolean;
  logo_type: string | null;
  logo_data: Buffer | null;
};

type LineRow = {
  id: string;
  in_dispute: boolean;
  position: number;
  item_id: string | null;
  item_code: string | null;
  description: string;
  quantity: string;
  unit_price: string;
  amount_cents: string;
  account_id: string;
  account_label: string;
  tax_rate_id: string | null;
  tax_rate_name: string | null;
  rate_millionths: number | null;
  tax_cents: string;
  service_date: string | null;
  source_ref: string | null;
};

const LOGO_TYPES = new Set(['image/png', 'image/jpeg']);

/** Reads one document by id inside the caller's workspace. `executor` lets a write transaction read its own rows. */
export const readInvoiceDocument = scoped(async function readInvoiceDocument(
  ctx: DomainContext,
  id: string,
  executor: Executor = db,
): Promise<InvoiceDocument> {
  if (!isUuid(id)) throw notFound('That invoice');
  const head = await executor.execute<HeadRow>(
    sql`select i.id, i.org_id, i.kind, i.number, i.status, i.issue_date::text, i.due_date::text, i.terms_id, t.name as terms_name, i.po_number, i.memo, i.internal_note,
               i.currency, i.subtotal_cents::text, i.tax_cents::text, i.total_cents::text, i.applied_cents::text, i.credited_cents::text, i.written_off_cents::text,
               i.balance_cents::text, i.sent_at::text, i.send_count, i.void_reason, i.credit_for_invoice_id, f.number as credit_for_number, i.recurring_invoice_id,
               i.source, case when i.source_flag_cleared_at is null then i.source_flag end as source_flag, i.version, i.last_entry_id,
               c.id as customer_id, coalesce(i.bill_to_code, c.code) as customer_code, coalesce(i.bill_to_name, c.name) as customer_name,
               case when i.bill_to_name is null then p.billing_contact_name else i.bill_to_contact end as billing_contact_name,
               p.billing_emails,
               case when i.bill_to_name is null then p.billing_address else i.bill_to_address end as billing_address,
               case when i.bill_to_name is null then null else coalesce(i.bill_to_emails, '{}'::text[]) end as sent_to,
               c.name as current_name, p.billing_contact_name as current_contact,
               s.company_name, o.name as org_name, s.company_address, s.remit_text, s.pdf_footer_enabled,
               a.content_type as logo_type, case when a.storage = 'db' then a.data end as logo_data
          from ledger.invoices i
          join core.customers c on c.id = i.customer_id
          join core.organization o on o.id = i.org_id
          left join ledger.customer_profiles p on p.org_id = i.org_id and p.customer_id = i.customer_id
          left join ledger.terms t on t.org_id = i.org_id and t.id = i.terms_id
          left join ledger.invoices f on f.org_id = i.org_id and f.id = i.credit_for_invoice_id
          left join ledger.settings s on s.org_id = i.org_id
          left join ledger.attachments a on a.org_id = i.org_id and a.id = s.logo_attachment_id
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${id}::uuid and i.deleted_at is null`,
  );
  const row = head.rows[0];
  if (!row) throw notFound('That invoice');
  const lineResult = await executor.execute<LineRow>(
    sql`select l.id, l.position, l.item_id, it.code as item_code, l.description, l.quantity::text, l.unit_price::text, l.amount_cents::text, l.account_id,
               (a.number || ' ' || a.name) as account_label, l.tax_rate_id, r.name as tax_rate_name, l.rate_millionths, l.tax_cents::text, l.service_date::text, l.source_ref,
               exists (select 1 from ledger.disputes d where d.org_id = l.org_id and d.invoice_line_id = l.id and d.status = 'open') as in_dispute
          from ledger.invoice_lines l
          join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
          left join ledger.items it on it.org_id = l.org_id and it.id = l.item_id
          left join ledger.tax_rates r on r.org_id = l.org_id and r.id = l.tax_rate_id
         where l.org_id = ${ctx.orgId}::uuid and l.invoice_id = ${id}::uuid
         order by l.position, l.created_at`,
  );
  const discountRows = lineResult.rows.filter((line) => discountFromRef(line.source_ref) !== null);
  const discountInput = discountRows.length > 0 ? discountFromRef(discountRows[0]!.source_ref) : null;
  const discountCents = discountRows.reduce((sum, line) => sum + BigInt(line.amount_cents), BigInt(0));
  const discount = discountInput
    ? {
        label: discountWords(discountInput),
        kind: discountInput.kind,
        value: discountInput.value,
        amountCents: discountCents.toString(),
        itemsSubtotalCents: (BigInt(row.subtotal_cents) - discountCents).toString(),
      }
    : null;
  const allLines: DocumentLine[] = lineResult.rows.map((line) => ({
    id: line.id,
    position: line.position,
    itemId: line.item_id,
    itemCode: line.item_code,
    description: line.description,
    quantity: line.quantity,
    unitPrice: line.unit_price,
    amountCents: line.amount_cents,
    accountId: line.account_id,
    accountLabel: line.account_label,
    taxRateId: line.tax_rate_id,
    taxRateName: line.tax_rate_name,
    rateMillionths: line.rate_millionths,
    taxCents: line.tax_cents,
    serviceDate: line.service_date,
    showQuantity: quantityTimesPriceMatches(line.quantity, line.unit_price, BigInt(line.amount_cents)),
    inDispute: line.in_dispute,
  }));
  const lines = allLines.filter((_, index) => discountFromRef(lineResult.rows[index]!.source_ref) === null);
  const rates = taxByRate(
    allLines.map((line) => ({
      amountCents: BigInt(line.amountCents),
      taxCents: BigInt(line.taxCents),
      taxRateId: line.taxRateId,
      taxRateName: line.taxRateName,
      rateMillionths: line.rateMillionths,
    })),
  );
  return {
    id: row.id,
    orgId: row.org_id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    termsId: row.terms_id,
    termsName: row.terms_name,
    poNumber: row.po_number,
    memo: row.memo,
    internalNote: row.internal_note,
    currency: row.currency,
    subtotalCents: row.subtotal_cents,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
    appliedCents: row.applied_cents,
    creditedCents: row.credited_cents,
    writtenOffCents: row.written_off_cents,
    balanceCents: row.balance_cents,
    sentAt: row.sent_at,
    sendCount: row.send_count,
    voidReason: row.void_reason,
    creditForInvoiceId: row.credit_for_invoice_id,
    creditForNumber: row.credit_for_number,
    recurringInvoiceId: row.recurring_invoice_id,
    source: row.source,
    sourceFlag: row.source_flag,
    version: row.version,
    lastEntryId: row.last_entry_id,
    customer: {
      id: row.customer_id,
      code: row.customer_code,
      name: row.customer_name,
      billingContactName: row.billing_contact_name,
      billingEmails: row.billing_emails ?? [],
      billingAddress: row.billing_address,
      sentTo: row.sent_to,
      current: { name: row.current_name, billingContactName: row.current_contact },
    },
    shop: {
      name: row.company_name?.trim() || row.org_name,
      address: row.company_address,
      remitText: row.remit_text,
      footer: row.pdf_footer_enabled,
      logo:
        row.logo_data && row.logo_type && LOGO_TYPES.has(row.logo_type)
          ? { contentType: row.logo_type, data: new Uint8Array(row.logo_data) }
          : null,
    },
    lines,
    discount,
    taxByRate: rates.map((rate) => ({
      ...rate,
      baseCents: rate.baseCents.toString(),
      taxCents: rate.taxCents.toString(),
    })),
  };
});

/** The file name of a document's PDF: `INV-1042.pdf`, or `Draft-invoice.pdf`. */
export function documentFileName(doc: Pick<InvoiceDocument, 'number' | 'kind'>): string {
  const base = doc.number ?? (doc.kind === 'invoice' ? 'Draft-invoice' : 'Draft-credit-note');
  return `${base.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;
}
