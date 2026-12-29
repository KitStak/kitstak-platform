/**
 * Ledger rows for the home page search: invoices, bills, customers, vendors and pages. Access is
 * Ledger's own rights table: invoices and customers need `money:read`, bills and vendors need
 * `ap:read`. A person with neither gets nothing, as in Ledger. Rows never carry amounts or
 * balances: the box says an invoice exists and for whom, Ledger shows the money.
 *
 * A sent invoice shows the customer name it was sent with (Ledger 0018, `bill_to_name`) and is found
 * by that name or the customer's name today; a draft has no copy and shows the customer as it is now.
 *
 * An approver's own queue (bills sent to them without `ap:read`) is left to Ledger for now.
 */
import { NAMES } from '@kitstak/permissions/apps/ledger';
import { sourceAccess } from '../permissions';
import 'server-only';
import { sql } from 'drizzle-orm';
import { ledgerUrls, resolveLedgerAccess, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { pagesFor } from '@/lib/search/pages';
import type { SearchResult } from '@/lib/search/types';
import {
  ROWS_PER_KIND,
  bestFirst,
  keywordsOf,
  label,
  matchesRecord,
  subtitleOf,
  text,
  type SearchContext,
  type SearchSource,
} from '../context';

type Row = Record<string, unknown> & { readonly id: string };

async function receivables(ctx: SearchContext, root: string): Promise<SearchResult[]> {
  const urls = ledgerUrls(root);
  const [invoices, customers] = await Promise.all([
    ctx.db.execute<Row>(sql`
      select i.id, i.number, i.kind, i.status, i.po_number, coalesce(i.bill_to_name, c.name) as customer,
             c.name as current_customer
        from ledger.invoices i
        join core.customers c on c.id = i.customer_id and c.org_id = i.org_id
       where i.org_id = ${ctx.orgId}::uuid
         and i.deleted_at is null
         and ${matchesRecord(ctx, sql`coalesce(nullif(i.number,''), i.id::text)`, [sql`i.number`, sql`i.po_number`, sql`i.bill_to_name`, sql`c.name`])}
       order by ${bestFirst(ctx.query, sql`i.number`)}, i.issue_date desc nulls last, i.created_at desc
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<Row>(sql`
      select c.id, c.name, c.code, c.official_name
        from core.customers c
       where c.org_id = ${ctx.orgId}::uuid
         and c.deleted_at is null
         and ${matchesRecord(ctx, sql`c.id`, [sql`c.name`, sql`c.code`, sql`c.official_name`])}
       order by ${bestFirst(ctx.query, sql`c.name`)}, c.name
       limit ${ROWS_PER_KIND}`),
  ]);
  const invoiceRows: SearchResult[] = invoices.rows.map((row) => {
    const number = text(row.number);
    const noun = row.kind === 'credit_note' ? 'Credit note' : 'Invoice';
    return {
      id: row.id,
      app: 'ledger',
      kind: 'invoice',
      title: number ? `${noun} ${number}` : `Draft ${noun.toLowerCase()}`,
      subtitle: subtitleOf(row.customer, label(row.status)),
      href: urls.invoice(number ?? row.id),
      // Ranking matches every word again, so the name of today has to be on the row too.
      ...keywordsOf(row.po_number, row.current_customer === row.customer ? null : row.current_customer),
    };
  });
  const customerRows: SearchResult[] = customers.rows.map((row) => ({
    id: row.id,
    app: 'ledger',
    kind: 'customer',
    title: text(row.name) ?? 'Customer',
    subtitle: subtitleOf(row.code),
    href: `${root}/customers/${encodeURIComponent(row.id)}`,
    // The legal name finds a customer too, without being shown.
    ...keywordsOf(row.official_name),
  }));
  return [...invoiceRows, ...customerRows];
}

async function payables(ctx: SearchContext, root: string): Promise<SearchResult[]> {
  const urls = ledgerUrls(root);
  const [bills, vendors] = await Promise.all([
    ctx.db.execute<Row>(sql`
      select b.id, b.number, b.kind, b.status, b.vendor_ref, v.name as vendor
        from ledger.bills b
        join core.vendors v on v.id = b.vendor_id and v.org_id = b.org_id
       where b.org_id = ${ctx.orgId}::uuid
         and b.deleted_at is null
         and ${matchesRecord(ctx, sql`coalesce(nullif(b.number,''), b.id::text)`, [sql`b.number`, sql`b.vendor_ref`, sql`v.name`])}
       order by ${bestFirst(ctx.query, sql`b.number`)}, b.bill_date desc nulls last, b.created_at desc
       limit ${ROWS_PER_KIND}`),
    ctx.db.execute<Row>(sql`
      select v.id, v.name
        from core.vendors v
       where v.org_id = ${ctx.orgId}::uuid
         and v.deleted_at is null
         and v.archived_at is null
         and ${matchesRecord(ctx, sql`v.id`, [sql`v.name`])}
       order by ${bestFirst(ctx.query, sql`v.name`)}, v.name
       limit ${ROWS_PER_KIND}`),
  ]);
  const billRows: SearchResult[] = bills.rows.map((row) => {
    const number = text(row.number);
    const noun = row.kind === 'vendor_credit' ? 'Vendor credit' : 'Bill';
    return {
      id: row.id,
      app: 'ledger',
      kind: 'bill',
      title: number ? `${noun} ${number}` : text(row.vendor_ref) ? `${noun} ${text(row.vendor_ref)}` : noun,
      subtitle: subtitleOf(row.vendor, label(row.status)),
      href: urls.bill(number ?? row.id),
      ...keywordsOf(row.vendor_ref),
    };
  });
  const vendorRows: SearchResult[] = vendors.rows.map((row) => ({
    id: row.id,
    app: 'ledger',
    kind: 'vendor',
    title: text(row.name) ?? 'Vendor',
    subtitle: null,
    href: `${root}/vendors/${encodeURIComponent(row.id)}`,
  }));
  return [...billRows, ...vendorRows];
}

export const searchLedger: SearchSource = async (ctx) => {
  const access = await resolveLedgerAccess(ctx.db as unknown as BridgeExecutor, {
    orgId: ctx.orgId,
    userId: ctx.userId,
  });

  const rights = new Set<string>(access.rights);
  const { check: can } = await sourceAccess(ctx, 'ledger', [
    { app: 'ledger', role: access.role, permissions: [...rights].flatMap((key) => NAMES[key] ?? []) },
  ]);
  if (!rights.size) return [];
  const root = ctx.appUrl.ledger;
  const pages = pagesFor(
    'ledger',
    new Set([...rights].filter((key) => can(NAMES[key]))),
    (path) => `${root}${path}`,
  );
  const [money, ap] = await Promise.all([
    rights.has('money:read') && can('ledger.money.read') ? receivables(ctx, root) : [],
    rights.has('ap:read') && can('ledger.payables.read') ? payables(ctx, root) : [],
  ]);
  return [...pages, ...money, ...ap];
};
