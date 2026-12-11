/**
 * One estimate as a plain document, in the shape the invoice PDF and view page already render
 * (`InvoiceDocument` with `estimate` set), so an estimate prints like the invoice it becomes. Rights
 * are the caller's job.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { notFound } from '@/server/errors';
import { quantityTimesPriceMatches, taxByRate } from '@/lib/calc/invoice-math';
import { discountFromRef, discountWords } from '@/lib/calc/discount';
import type { EstimateStatus } from '@/lib/calc/estimate-status';
import type { InvoiceDocument, DocumentLine } from './invoice-document';
import { isUuid, type DomainContext } from './_shared';
import type { PostalAddress } from './customers';

export interface EstimateDocument extends InvoiceDocument {
  readonly estimateStatus: EstimateStatus;
  readonly expiresOn: string | null;
  readonly invoiceId: string | null;
  readonly decidedAt: string | null;
  readonly decidedName: string | null;
  readonly decidedNote: string | null;
}

type HeadRow = {
  id: string;
  org_id: string;
  number: string | null;
  status: EstimateStatus;
  issue_date: string;
  expires_on: string | null;
  po_number: string | null;
  memo: string | null;
  internal_note: string | null;
  currency: string;
  subtotal_cents: string;
  tax_cents: string;
  total_cents: string;
  sent_at: string | null;
  send_count: number;
  version: number;
  invoice_id: string | null;
  decided_at: string | null;
  decided_name: string | null;
  decided_note: string | null;
  customer_id: string;
  customer_code: string;
  customer_name: string;
  billing_contact_name: string | null;
  billing_emails: string[] | null;
  billing_address: PostalAddress | null;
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
  source_ref: string | null;
};

const LOGO_TYPES = new Set(['image/png', 'image/jpeg']);

export const readEstimateDocument = scoped(async function readEstimateDocument(
  ctx: DomainContext,
  id: string,
  executor: Executor = db,
): Promise<EstimateDocument> {
  if (!isUuid(id)) throw notFound('That estimate');
  const head = await executor.execute<HeadRow>(
    sql`select e.id, e.org_id, e.number, e.status, e.issue_date::text, e.expires_on::text, e.po_number, e.memo, e.internal_note, e.currency,
               e.subtotal_cents::text, e.tax_cents::text, e.total_cents::text, e.sent_at::text, e.send_count, e.version, e.invoice_id,
               e.decided_at::text, e.decided_name, e.decided_note,
               c.id as customer_id, c.code as customer_code, c.name as customer_name, p.billing_contact_name, p.billing_emails, p.billing_address,
               s.company_name, o.name as org_name, s.company_address, s.remit_text, s.pdf_footer_enabled,
               a.content_type as logo_type, case when a.storage = 'db' then a.data end as logo_data
          from ledger.estimates e
          join core.customers c on c.id = e.customer_id
          join core.organization o on o.id = e.org_id
          left join ledger.customer_profiles p on p.org_id = e.org_id and p.customer_id = e.customer_id
          left join ledger.settings s on s.org_id = e.org_id
          left join ledger.attachments a on a.org_id = e.org_id and a.id = s.logo_attachment_id
         where e.org_id = ${ctx.orgId}::uuid and e.id = ${id}::uuid and e.deleted_at is null`,
  );
  const row = head.rows[0];
  if (!row) throw notFound('That estimate');
  const lineResult = await executor.execute<LineRow>(
    sql`select l.id, l.position, l.item_id, it.code as item_code, l.description, l.quantity::text, l.unit_price::text, l.amount_cents::text, l.account_id,
               (a.number || ' ' || a.name) as account_label, l.tax_rate_id, r.name as tax_rate_name, l.rate_millionths, l.tax_cents::text, l.source_ref
          from ledger.estimate_lines l
          join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
          left join ledger.items it on it.org_id = l.org_id and it.id = l.item_id
          left join ledger.tax_rates r on r.org_id = l.org_id and r.id = l.tax_rate_id
         where l.org_id = ${ctx.orgId}::uuid and l.estimate_id = ${id}::uuid
         order by l.position, l.created_at`,
  );
  // Discount lines read back as the Discount row under the subtotal, as on an invoice.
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
    serviceDate: null,
    showQuantity: quantityTimesPriceMatches(line.quantity, line.unit_price, BigInt(line.amount_cents)),
    inDispute: false,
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
    kind: 'invoice',
    number: row.number,
    // The paper is stamped DRAFT only while it is a draft; nothing on it is owed.
    status: row.status === 'draft' ? 'draft' : 'sent',
    issueDate: row.issue_date,
    dueDate: null,
    termsId: null,
    termsName: null,
    poNumber: row.po_number,
    memo: row.memo,
    internalNote: row.internal_note,
    currency: row.currency,
    subtotalCents: row.subtotal_cents,
    taxCents: row.tax_cents,
    totalCents: row.total_cents,
    appliedCents: '0',
    creditedCents: '0',
    writtenOffCents: '0',
    balanceCents: '0',
    sentAt: row.sent_at,
    sendCount: row.send_count,
    voidReason: null,
    creditForInvoiceId: null,
    creditForNumber: null,
    recurringInvoiceId: null,
    source: 'manual',
    version: row.version,
    lastEntryId: null,
    customer: {
      id: row.customer_id,
      code: row.customer_code,
      name: row.customer_name,
      billingContactName: row.billing_contact_name,
      billingEmails: row.billing_emails ?? [],
      billingAddress: row.billing_address,
      sentTo: null,
      current: { name: row.customer_name, billingContactName: row.billing_contact_name },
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
    estimate: { expiresOn: row.expires_on },
    estimateStatus: row.status,
    expiresOn: row.expires_on,
    invoiceId: row.invoice_id,
    decidedAt: row.decided_at,
    decidedName: row.decided_name,
    decidedNote: row.decided_note,
  };
});

/** The file name of an estimate's PDF: `EST-1001.pdf`, or `Draft-estimate.pdf`. */
export function estimateFileName(doc: Pick<InvoiceDocument, 'number'>): string {
  return `${(doc.number ?? 'Draft-estimate').replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;
}
