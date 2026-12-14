/**
 * Estimate reads: the list on `/invoices/estimates`, one estimate with its emails and timeline, and
 * the estimate an invoice was made from. "Expired" is worked out here from the good until date.
 */
import 'server-only';
import { mayRecordPricing, recordQuoteApproval } from './quote-delivery';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  estimateShownStatus,
  type EstimateShownStatus,
  type EstimateStatus,
} from '@/lib/calc/estimate-status';
import { requireRight } from './access';
import { orgToday } from './invoices';
import { readEstimateDocument, type EstimateDocument } from './estimate-document';
import { isUuid, type DomainContext } from './_shared';

export interface EstimateListRow {
  readonly id: string;
  readonly number: string | null;
  readonly status: EstimateShownStatus;
  readonly customerName: string;
  readonly issueDate: string;
  readonly expiresOn: string | null;
  readonly totalCents: string;
  readonly invoiceId: string | null;
  readonly invoiceNumber: string | null;
}

export const ESTIMATE_TABS = ['open', 'draft', 'accepted', 'closed', 'all'] as const;
export type EstimateTab = (typeof ESTIMATE_TABS)[number];

function inTab(tab: EstimateTab, status: EstimateShownStatus): boolean {
  if (tab === 'all') return true;
  if (tab === 'open') return status === 'sent';
  if (tab === 'draft') return status === 'draft';
  if (tab === 'accepted') return status === 'accepted';
  return status === 'declined' || status === 'expired' || status === 'invoiced';
}

export const listEstimates = scoped(async function listEstimates(
  ctx: DomainContext,
  tab: EstimateTab = 'all',
): Promise<{
  readonly rows: readonly EstimateListRow[];
  readonly counts: Readonly<Record<EstimateTab, number>>;
  readonly today: string;
}> {
  await requireRight(ctx, 'money:read');
  const today = await orgToday(ctx);
  const result = await db.execute<{
    id: string;
    number: string | null;
    status: EstimateStatus;
    customer_name: string;
    issue_date: string;
    expires_on: string | null;
    total_cents: string;
    invoice_id: string | null;
    invoice_number: string | null;
  }>(
    sql`select e.id, e.number, e.status, c.name as customer_name, e.issue_date::text, e.expires_on::text, e.total_cents::text, e.invoice_id, i.number as invoice_number
          from ledger.estimates e
          join core.customers c on c.id = e.customer_id
          left join ledger.invoices i on i.org_id = e.org_id and i.id = e.invoice_id
         where e.org_id = ${ctx.orgId}::uuid and e.deleted_at is null
         order by e.issue_date desc, e.created_at desc
         limit 500`,
  );
  const all = result.rows.map((row) => ({
    id: row.id,
    number: row.number,
    status: estimateShownStatus(row.status, row.expires_on, today),
    customerName: row.customer_name,
    issueDate: row.issue_date,
    expiresOn: row.expires_on,
    totalCents: row.total_cents,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
  }));
  const counts = Object.fromEntries(
    ESTIMATE_TABS.map((name) => [name, all.filter((row) => inTab(name, row.status)).length]),
  ) as Record<EstimateTab, number>;
  return { rows: all.filter((row) => inTab(tab, row.status)), counts, today };
});

export interface EstimateDetail {
  readonly doc: EstimateDocument;
  readonly shown: EstimateShownStatus;
  readonly today: string;
  readonly invoiceNumber: string | null;
  readonly emails: readonly {
    readonly id: string;
    readonly subject: string;
    readonly to: readonly string[];
    readonly status: string;
    readonly provider: string | null;
    readonly error: string | null;
    readonly createdAt: string;
  }[];
  readonly timeline: readonly {
    readonly id: string;
    readonly verb: string;
    readonly who: string | null;
    readonly actorKind: string;
    readonly at: string;
  }[];
  readonly linkViews: number;
}

/** One estimate by id or EST number, or null. */
export const getEstimateDetail = scoped(async function getEstimateDetail(
  ctx: DomainContext,
  ref: string,
): Promise<EstimateDetail | null> {
  const access = await requireRight(ctx, 'money:read');
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 80) return null;
  const found = await db.execute<{ id: string }>(
    isUuid(trimmed)
      ? sql`select id from ledger.estimates where org_id = ${ctx.orgId}::uuid and id = ${trimmed}::uuid and deleted_at is null`
      : sql`select id from ledger.estimates where org_id = ${ctx.orgId}::uuid and lower(number) = lower(${trimmed}) and deleted_at is null`,
  );
  const id = found.rows[0]?.id;
  if (!id) return null;
  if (process.env.KITSTAK_QUOTE_OUTBOX === '1' && access.rights.includes('invoice:write')) {
    await recordQuoteApproval(db, ctx.orgId, id, () => mayRecordPricing(ctx)).catch(() => {
      console.warn('[ledger] quote delivery unavailable');
    });
  }
  const [doc, today, extra, emails, timeline] = await Promise.all([
    readEstimateDocument(ctx, id),
    orgToday(ctx),
    db.execute<{ invoice_number: string | null; views: number }>(
      sql`select (select i.number from ledger.estimates e join ledger.invoices i on i.org_id = e.org_id and i.id = e.invoice_id where e.org_id = ${ctx.orgId}::uuid and e.id = ${id}::uuid) as invoice_number,
                 (select count(*)::int from ledger.activity a where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'estimate' and a.entity_id = ${id}::uuid and a.verb = 'estimate.viewed') as views`,
    ),
    db.execute<{
      id: string;
      subject: string;
      to: string[];
      status: string;
      provider: string | null;
      error: string | null;
      created_at: string;
    }>(
      sql`select id, subject, "to", status, provider, error, created_at::text from ledger.emails
           where org_id = ${ctx.orgId}::uuid and kind = 'estimate' and entity_id = ${id}::uuid order by created_at desc limit 20`,
    ),
    db.execute<{ id: string; verb: string; who: string | null; actor_kind: string; at: string }>(
      sql`select a.id, a.verb, u.name as who, a.actor_kind, a.created_at::text as at from ledger.activity a left join core."user" u on u.id = a.actor_id
           where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'estimate' and a.entity_id = ${id}::uuid order by a.created_at desc limit 50`,
    ),
  ]);
  return {
    doc,
    shown: estimateShownStatus(doc.estimateStatus, doc.expiresOn, today),
    today,
    invoiceNumber: extra.rows[0]?.invoice_number ?? null,
    emails: emails.rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      to: row.to,
      status: row.status,
      provider: row.provider,
      error: row.error,
      createdAt: row.created_at,
    })),
    timeline: timeline.rows.map((row) => ({
      id: row.id,
      verb: row.verb,
      who: row.who,
      actorKind: row.actor_kind,
      at: row.at,
    })),
    linkViews: extra.rows[0]?.views ?? 0,
  };
});

/** The estimate an invoice was made from, for the link back on the invoice page. */
export const estimateForInvoice = scoped(async function estimateForInvoice(
  ctx: DomainContext,
  invoiceId: string,
): Promise<{ readonly id: string; readonly number: string } | null> {
  if (!isUuid(invoiceId)) return null;
  const result = await db.execute<{ id: string; number: string }>(
    sql`select id, number from ledger.estimates where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and deleted_at is null limit 1`,
  );
  return result.rows[0] ?? null;
});
