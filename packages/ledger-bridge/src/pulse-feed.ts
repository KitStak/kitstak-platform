/**
 * The full state feed Pulse pulls from Ledger (docs/ledger/SPEC.md 9.4). A system read: Pulse's sync
 * runs without a person. Pulse upserts by `ref` and soft deletes rows whose ref is gone in open
 * months, like its WMS billing sync, so voiding an invoice removes it from Pulse.
 *
 *   Sent invoice line        revenue, kind invoice (billed memo), date = issue date, amount without tax
 *   Credit note line         the same, negative
 *   Approved bill line       cost, on an account with a Pulse cost category, scope job, client or company
 *   Approved expense line    the same
 *
 * Labor accounts have no category and are never sent: Pulse costs labor from hours. Returns null
 * when Ledger is not here or the read failed; Pulse then leaves its Ledger rows as they are.
 */
import { sql } from 'drizzle-orm';
import { ledgerAvailability } from './availability';
import { isUuid, query, type BridgeExecutor } from './executor';
import type { PulseFeedRow } from './types';

/** Categories Pulse keeps at company scope when a line has no job or client. */
export const COMPANY_COST_CATEGORIES = ['rent', 'utilities', 'equipment', 'salaried_staff', 'insurance', 'other'] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface FeedRow {
  readonly kind: 'revenue' | 'cost';
  readonly line_id: string;
  readonly job_id: string | null;
  readonly customer_id: string | null;
  readonly entry_date: string;
  readonly amount: string;
  readonly category: string | null;
  readonly label: string | null;
  readonly service_label: string | null;
  readonly number: string | null;
}

export async function feedForPulse(
  db: BridgeExecutor,
  orgId: string,
  range: { readonly from: string; readonly to: string },
): Promise<readonly PulseFeedRow[] | null> {
  if (!isUuid(orgId) || !ISO_DATE.test(range.from) || !ISO_DATE.test(range.to)) return null;
  try {
    const availability = await ledgerAvailability(db);
    if (!availability.available) return null;
    const companyList = sql.join(
      COMPANY_COST_CATEGORIES.map((category) => sql`${category}`),
      sql`, `,
    );
    const rows = await query<FeedRow>(
      db,
      sql`select * from (
          select 'revenue' as kind, l.id::text as line_id, l.pulse_job_id::text as job_id, i.customer_id::text as customer_id,
                 i.issue_date::text as entry_date,
                 (case when i.kind = 'credit_note' then -l.amount_cents else l.amount_cents end)::text as amount,
                 null::text as category, l.description as label,
                 (select s.meta ->> 'operationType' from ledger.invoice_sources s
                   where s.org_id = l.org_id and s.invoice_id = l.invoice_id and s.active and s.meta ->> 'lineRef' = l.source_ref limit 1) as service_label,
                 i.number as number
            from ledger.invoice_lines l join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
           where l.org_id = ${orgId}::uuid and i.deleted_at is null and not i.is_sample
             and ((i.kind = 'invoice' and i.status in ('sent', 'partially_paid', 'paid')) or (i.kind = 'credit_note' and i.status in ('open', 'applied')))
             and i.issue_date between ${range.from}::date and ${range.to}::date
          union all
          select 'cost', l.id::text, l.pulse_job_id::text, l.customer_id::text, b.bill_date::text, l.amount_cents::text, a.pulse_cost_category,
                 coalesce(nullif(l.description, ''), v.name), null, b.number
            from ledger.bill_lines l join ledger.bills b on b.org_id = l.org_id and b.id = l.bill_id
            join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
            left join core.vendors v on v.id = b.vendor_id
           where l.org_id = ${orgId}::uuid and b.kind = 'bill' and b.status in ('approved', 'scheduled', 'paid') and b.deleted_at is null and not b.is_sample
             and a.pulse_cost_category is not null
             and (l.pulse_job_id is not null or l.customer_id is not null or a.pulse_cost_category in (${companyList}))
             and b.bill_date between ${range.from}::date and ${range.to}::date
          union all
          select 'cost', l.id::text, l.pulse_job_id::text, l.customer_id::text, e.spent_on::text, l.amount_cents::text, a.pulse_cost_category,
                 coalesce(nullif(l.memo, ''), e.merchant), null, e.number
            from ledger.expense_lines l join ledger.expenses e on e.org_id = l.org_id and e.id = l.expense_id
            join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${orgId}::uuid and e.status in ('approved', 'paid') and e.deleted_at is null and not e.is_sample
             and a.pulse_cost_category is not null
             and (l.pulse_job_id is not null or l.customer_id is not null or a.pulse_cost_category in (${companyList}))
             and e.spent_on between ${range.from}::date and ${range.to}::date
          ) feed order by entry_date, line_id`,
    );
    return rows.map((row) => ({
      kind: row.kind,
      ref: `ledger:line:${row.line_id}`,
      jobId: row.job_id,
      clientCustomerId: row.customer_id,
      entryDate: row.entry_date,
      amountCents: row.amount,
      category: row.category,
      scope: row.job_id ? 'job' : row.customer_id ? 'client' : 'company',
      label: (row.label ?? '').slice(0, 200) || (row.number ?? 'Ledger'),
      serviceLabel: row.service_label,
      documentNumber: row.number,
    }));
  } catch {
    return null;
  }
}

/** True once the org has sent a real invoice: Pulse then switches `billed_source` to Ledger. */
export async function ledgerHasSentInvoices(db: BridgeExecutor, orgId: string): Promise<boolean> {
  if (!isUuid(orgId)) return false;
  try {
    const availability = await ledgerAvailability(db);
    if (!availability.available) return false;
    const rows = await query<{ ok: boolean }>(
      db,
      sql`select exists(select 1 from ledger.invoices where org_id = ${orgId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid', 'paid')
                        and deleted_at is null and not is_sample) as ok`,
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}
