/**
 * Money reads for the siblings (docs/ledger/SPEC.md 9.1, 9.6, 9.7, 10): a customer's balance, the
 * open invoices list, the invoice a WMS bill, Pulse job or program period landed on, the Portal money
 * tiles, the switcher badge and the setup signals.
 *
 * Every read resolves the reader's Ledger access first (`resolveLedgerAccess`). AR amounts need
 * `money:read` or the per person `sees_balances` switch, AP amounts need `ap:read`; without them the
 * amount fields are `null` and the answer carries `moneyHidden: true`, while counts and days past
 * due stay (CRM shows "34 days past due · 3 open invoices" with no amount). Reads never throw: a
 * database without Ledger, a person with no Ledger role, or an error answers `{ available: false }`.
 * Dates use the workspace's own time zone from `ledger.settings`.
 */
import { crmRead } from '@kitstak/db/crm-read';
import { sql } from 'drizzle-orm';
import { ledgerAvailability } from './availability';
import { resolveLedgerAccess } from './access';
import { isUuid, list, query, queryOne, toCount, type BridgeExecutor } from './executor';
import { COMPANY_COST_CATEGORIES } from './pulse-feed';
import type {
  CrmItemCustomers,
  CustomerBalance,
  CustomerBalances,
  InvoiceForSource,
  LedgerAccess,
  LedgerAttention,
  LedgerMoneyTiles,
  LedgerOverheadSummary,
  LedgerReader,
  LedgerSetupSignals,
  LedgerUnavailable,
  OpenInvoices,
  PastDueCustomers,
  WmsBillsInLedger,
} from './types';

const unavailable = (reason: LedgerUnavailable['reason']): LedgerUnavailable => ({
  available: false,
  reason,
});

/** Availability plus access, the opening of every read. */
async function open(
  db: BridgeExecutor,
  who: LedgerReader,
): Promise<{ readonly access: LedgerAccess } | LedgerUnavailable> {
  if (!isUuid(who.orgId) || !isUuid(who.userId)) return unavailable('error');
  const availability = await ledgerAvailability(db);
  if (!availability.available) return unavailable(availability.reason);
  const access = await resolveLedgerAccess(db, who);
  if (access.role === 'none' && !access.seesBalances) return unavailable('no_access');
  return { access };
}

const seesAr = (access: LedgerAccess): boolean => access.seesBalances || access.rights.includes('money:read');
const seesAp = (access: LedgerAccess): boolean => access.rights.includes('ap:read');
const money = (shown: boolean, value: unknown): string | null => (shown ? String(value ?? '0') : null);

/** The workspace's today, from Ledger's own time zone. */
const todaySql = (orgId: string) =>
  sql`coalesce((select (now() at time zone s.timezone)::date from ledger.settings s where s.org_id = ${orgId}::uuid), current_date)`;

interface BalanceRow {
  readonly customer_id: string;
  readonly balance: string;
  readonly past_due: string;
  readonly in_dispute: string;
  readonly open_count: number;
  readonly oldest_number: string | null;
  readonly oldest_due: string | null;
  readonly oldest_days: number | null;
  readonly promise_date: string | null;
  readonly promise_amount: string | null;
  readonly promise_status: string | null;
}

function balanceSql(orgId: string, customerIds: readonly string[]) {
  return sql`
    with today as (select ${todaySql(orgId)} as d),
    open_inv as (
      select i.id, i.customer_id, i.number, i.due_date, i.balance_cents
        from ledger.invoices i
       where i.org_id = ${orgId}::uuid and i.customer_id in ${list(customerIds)} and i.kind = 'invoice'
         and i.status in ('sent', 'partially_paid') and i.deleted_at is null and i.balance_cents > 0
    )
    select c.id as customer_id,
           (coalesce((select sum(o.balance_cents) from open_inv o where o.customer_id = c.id), 0)
             - coalesce((select sum(n.balance_cents) from ledger.invoices n where n.org_id = c.org_id and n.customer_id = c.id and n.kind = 'credit_note'
                           and n.status = 'open' and n.deleted_at is null), 0)
             - coalesce((select sum(p.unapplied_cents) from ledger.payments p where p.org_id = c.org_id and p.customer_id = c.id and p.kind = 'received'), 0))::text as balance,
           coalesce((select sum(o.balance_cents) from open_inv o, today where o.customer_id = c.id and o.due_date < today.d), 0)::text as past_due,
           coalesce((select sum(d.amount_cents) from ledger.disputes d join open_inv o on o.id = d.invoice_id where d.org_id = c.org_id and d.status = 'open' and o.customer_id = c.id), 0)::text as in_dispute,
           (select count(*)::int from open_inv o where o.customer_id = c.id) as open_count,
           oldest.number as oldest_number, oldest.due_date::text as oldest_due, oldest.days as oldest_days,
           pr.promised_date::text as promise_date, pr.amount_cents::text as promise_amount, pr.status as promise_status
      from core.customers c
      left join lateral (select o.number, o.due_date, greatest((select d from today) - o.due_date, 0)::int as days
                           from open_inv o where o.customer_id = c.id order by o.due_date nulls last, o.number limit 1) oldest on true
      left join lateral (select p.promised_date, p.amount_cents, p.status from ledger.promises p
                          where p.org_id = c.org_id and p.customer_id = c.id and p.status in ('pending', 'missed')
                          order by (p.status = 'pending') desc, p.promised_date desc limit 1) pr on true
     where c.org_id = ${orgId}::uuid and c.id in ${list(customerIds)}`;
}

function toBalance(row: BalanceRow, shown: boolean): CustomerBalance {
  return {
    available: true,
    coreCustomerId: row.customer_id,
    moneyHidden: !shown,
    balanceCents: money(shown, row.balance),
    pastDueCents: money(shown, row.past_due),
    inDisputeCents: money(shown, row.in_dispute),
    openCount: toCount(row.open_count),
    oldestOpen: row.oldest_number
      ? { number: row.oldest_number, dueDate: row.oldest_due, daysPastDue: toCount(row.oldest_days) }
      : null,
    promise: row.promise_date
      ? {
          date: row.promise_date,
          amountCents: money(shown, row.promise_amount),
          status: row.promise_status === 'missed' ? 'missed' : 'pending',
        }
      : null,
  };
}

/** The customer a CRM account item is linked to (`crm.customer_links`, else Ledger's own pointer). */
async function customerForCrmItem(db: BridgeExecutor, orgId: string, itemId: string): Promise<string | null> {
  const crm = await queryOne<{ ok: boolean }>(
    db,
    sql`select to_regclass('crm.customer_links') is not null as ok`,
  );
  if (crm?.ok) {
    const linked = await queryOne<{ id: string }>(
      db,
      sql`select core_customer_id::text as id from ${crmRead.customer_links(orgId)} scoped_customer_links where org_id = ${orgId}::uuid and item_id = ${itemId}::uuid limit 1`,
    );
    if (linked) return linked.id;
  }
  const own = await queryOne<{ id: string }>(
    db,
    sql`select customer_id::text as id from ledger.customer_profiles where org_id = ${orgId}::uuid and crm_account_item_id = ${itemId}::uuid limit 1`,
  );
  return own?.id ?? null;
}

/** One customer's balance, past due, in dispute, oldest open invoice and promise (CRM Money tab). */
export async function getCustomerBalance(
  db: BridgeExecutor,
  who: LedgerReader,
  target: { readonly coreCustomerId?: string | null; readonly crmAccountItemId?: string | null },
): Promise<CustomerBalance | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    let customerId = target.coreCustomerId && isUuid(target.coreCustomerId) ? target.coreCustomerId : null;
    if (!customerId && target.crmAccountItemId && isUuid(target.crmAccountItemId))
      customerId = await customerForCrmItem(db, who.orgId, target.crmAccountItemId);
    if (!customerId) return unavailable('not_linked');
    const row = await queryOne<BalanceRow>(db, balanceSql(who.orgId, [customerId]));
    if (!row) return unavailable('not_linked');
    return toBalance(row, seesAr(opened.access));
  } catch {
    return unavailable('error');
  }
}

/** Balances for a list of customers at once (balance columns on CRM boards). At most 500 ids. */
export async function getCustomerBalances(
  db: BridgeExecutor,
  who: LedgerReader,
  input: { readonly coreCustomerIds: readonly string[] },
): Promise<CustomerBalances | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    const ids = [...new Set(input.coreCustomerIds.filter(isUuid))].slice(0, 500);
    if (ids.length === 0) return { available: true, moneyHidden: !seesAr(opened.access), byCustomer: {} };
    const rows = await query<BalanceRow>(db, balanceSql(who.orgId, ids));
    const shown = seesAr(opened.access);
    const byCustomer: Record<string, CustomerBalance> = {};
    for (const row of rows) byCustomer[row.customer_id] = toBalance(row, shown);
    return { available: true, moneyHidden: !shown, byCustomer };
  } catch {
    return unavailable('error');
  }
}

/** Resolve indexed receipts against the current customer, role, balance and
 * invoice revision. A void, new payment or edit invalidates an old marker. */
export async function confirmedInvoicePayments(
  db: BridgeExecutor,
  who: LedgerReader,
  customerId: string,
  notices: readonly { id: string; revision: string; at: string }[],
) {
  if (!isUuid(customerId) || !notices.length) return [];
  const opened = await open(db, who);
  if (!('access' in opened) || !seesAr(opened.access)) return [];
  const ids = notices
    .map((n) => n.id)
    .filter(isUuid)
    .slice(0, 50);
  if (!ids.length) return [];
  const invoices = await query<{ id: string; number: string; revision: string }>(
    db,
    sql`
    select id::text,number,version::text revision from ledger.invoices
    where org_id=${who.orgId}::uuid and customer_id=${customerId}::uuid
    and id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`,`,
    )})
    and kind='invoice' and status='paid' and balance_cents=0 and applied_cents>0 and not is_sample and deleted_at is null`,
  );
  return notices
    .flatMap((n) => {
      const invoice = invoices.find((i) => i.id === n.id && i.revision === n.revision);
      return invoice ? [{ number: invoice.number, paidAt: n.at }] : [];
    })
    .slice(0, 5);
}

/** A customer's open invoices, oldest due first. */
export async function listOpenInvoices(
  db: BridgeExecutor,
  who: LedgerReader,
  input: { readonly coreCustomerId: string; readonly limit?: number },
): Promise<OpenInvoices | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    if (!isUuid(input.coreCustomerId)) return unavailable('not_linked');
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 50);
    const shown = seesAr(opened.access);
    const rows = await query<{
      id: string;
      number: string;
      issue_date: string;
      due_date: string | null;
      total: string;
      balance: string;
      status: string;
      days: number;
    }>(
      db,
      sql`select i.id::text, i.number, i.issue_date::text, i.due_date::text, i.total_cents::text as total, i.balance_cents::text as balance, i.status,
                 greatest(${todaySql(who.orgId)} - coalesce(i.due_date, i.issue_date), 0)::int as days
            from ledger.invoices i
           where i.org_id = ${who.orgId}::uuid and i.customer_id = ${input.coreCustomerId}::uuid and i.kind = 'invoice'
             and i.status in ('sent', 'partially_paid') and i.deleted_at is null and i.balance_cents > 0
           order by i.due_date nulls last, i.number limit ${limit}`,
    );
    return {
      available: true,
      moneyHidden: !shown,
      invoices: rows.map((row) => ({
        id: row.id,
        number: row.number,
        issueDate: row.issue_date,
        dueDate: row.due_date,
        totalCents: money(shown, row.total),
        balanceCents: money(shown, row.balance),
        status: row.status === 'partially_paid' ? 'partially_paid' : 'sent',
        daysPastDue: toCount(row.days),
        path: `/invoices/${encodeURIComponent(row.number)}`,
      })),
    };
  } catch {
    return unavailable('error');
  }
}

/**
 * The live invoice a sibling record is on (WMS bill detail: "On invoice INV-1042 · Sent"). A program
 * answers for any output or fee row whose ref starts with `id`. Null when it is on none.
 */
export async function getInvoiceForSource(
  db: BridgeExecutor,
  who: LedgerReader,
  source: { readonly type: 'wms_bill' | 'pulse_job' | 'program'; readonly id: string },
): Promise<InvoiceForSource | null | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    const id = source.id.trim();
    if (!id || id.length > 200) return null;
    const match =
      source.type === 'wms_bill'
        ? sql`s.source_type = 'wms_bill' and s.source_ref = ${`wms:bill:${id}`}`
        : source.type === 'pulse_job'
          ? sql`s.source_type = 'pulse_job' and s.source_ref like ${`pulse:job:${id}:%`}`
          : sql`s.source_type in ('program_output', 'program_fee') and s.meta ->> 'programId' = ${id}`;
    const row = await queryOne<{
      id: string;
      number: string | null;
      status: string;
      total: string;
      issue_date: string;
    }>(
      db,
      sql`select i.id::text, i.number, i.status, i.total_cents::text as total, i.issue_date::text
            from ledger.invoice_sources s join ledger.invoices i on i.org_id = s.org_id and i.id = s.invoice_id
           where s.org_id = ${who.orgId}::uuid and s.active and i.deleted_at is null and i.status <> 'void' and ${match}
           order by i.issue_date desc, i.created_at desc limit 1`,
    );
    if (!row) return null;
    const shown = seesAr(opened.access);
    return {
      invoiceId: row.id,
      number: row.number,
      status: row.status as InvoiceForSource['status'],
      issueDate: row.issue_date,
      totalCents: money(shown, row.total),
      moneyHidden: !shown,
      path: `/invoices/${encodeURIComponent(row.number ?? row.id)}`,
    };
  } catch {
    return unavailable('error');
  }
}

/** Portal tiles: owed to you, past due, bills due in 7 days, bills past due. Each amount by its right. */
export async function getMoneyTiles(
  db: BridgeExecutor,
  who: LedgerReader,
): Promise<LedgerMoneyTiles | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    const row = await queryOne<{
      owed: string;
      past_due: string;
      past_due_count: number;
      bills_due: string;
      bills_due_count: number;
      bills_past: string;
      bills_past_count: number;
    }>(
      db,
      sql`with today as (select ${todaySql(who.orgId)} as d)
          select
            coalesce((select sum(balance_cents) from ledger.invoices where org_id = ${who.orgId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null), 0)::text as owed,
            coalesce((select sum(balance_cents) from ledger.invoices, today where org_id = ${who.orgId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null and due_date < today.d), 0)::text as past_due,
            (select count(*)::int from ledger.invoices, today where org_id = ${who.orgId}::uuid and kind = 'invoice' and status in ('sent', 'partially_paid') and deleted_at is null and due_date < today.d) as past_due_count,
            coalesce((select sum(balance_cents) from ledger.bills, today where org_id = ${who.orgId}::uuid and kind = 'bill' and status in ('approved', 'scheduled') and balance_cents > 0 and deleted_at is null
                        and due_date between today.d and today.d + 7), 0)::text as bills_due,
            (select count(*)::int from ledger.bills, today where org_id = ${who.orgId}::uuid and kind = 'bill' and status in ('approved', 'scheduled') and balance_cents > 0 and deleted_at is null
                        and due_date between today.d and today.d + 7) as bills_due_count,
            coalesce((select sum(balance_cents) from ledger.bills, today where org_id = ${who.orgId}::uuid and kind = 'bill' and status in ('approved', 'scheduled') and balance_cents > 0 and deleted_at is null
                        and due_date < today.d), 0)::text as bills_past,
            (select count(*)::int from ledger.bills, today where org_id = ${who.orgId}::uuid and kind = 'bill' and status in ('approved', 'scheduled') and balance_cents > 0 and deleted_at is null
                        and due_date < today.d) as bills_past_count`,
    );
    const ar = seesAr(opened.access);
    const ap = seesAp(opened.access);
    return {
      available: true,
      seesAr: ar,
      seesAp: ap,
      owedToYouCents: money(ar, row?.owed),
      pastDueCents: money(ar, row?.past_due),
      pastDueCount: ar ? toCount(row?.past_due_count) : null,
      billsDueSoonCents: money(ap, row?.bills_due),
      billsDueSoonCount: ap ? toCount(row?.bills_due_count) : null,
      billsPastDueCents: money(ap, row?.bills_past),
      billsPastDueCount: ap ? toCount(row?.bills_past_count) : null,
    };
  } catch {
    return unavailable('error');
  }
}

const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** The longest range the overhead summary answers: a little over three years. */
const OVERHEAD_MAX_DAYS = 1200;

/** True for a real calendar day `YYYY-MM-DD` (no 2026-02-30). */
function isDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Overhead over a date range (inclusive, on the journal entry date): posted expense net on expense accounts whose
 * Pulse cost category is a company one, by category, sample entries left out. A bad or reversed range, or one longer
 * than about three years, answers unavailable. Amounts need `money:read`; without it they are null.
 */
export async function getOverheadSummary(
  db: BridgeExecutor,
  who: LedgerReader,
  range: { readonly from: string; readonly to: string },
): Promise<LedgerOverheadSummary | LedgerUnavailable> {
  if (!isDay(range.from) || !isDay(range.to) || range.from > range.to) return unavailable('error');
  if ((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 > OVERHEAD_MAX_DAYS)
    return unavailable('error');
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    const shown = opened.access.rights.includes('money:read');
    const amounts = new Map<string, number>();
    if (shown) {
      const categories = sql.join(
        COMPANY_COST_CATEGORIES.map((category) => sql`${category}`),
        sql`, `,
      );
      const rows = await query<{ category: string; cents: string }>(
        db,
        sql`select a.pulse_cost_category as category, sum(l.debit_cents - l.credit_cents)::text as cents
              from ledger.journal_lines l
              join ledger.journal_entries e on e.org_id = l.org_id and e.id = l.entry_id
              join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
             where l.org_id = ${who.orgId}::uuid and not e.is_sample and a.type = 'expense' and a.pulse_cost_category in (${categories})
               and l.entry_date between ${range.from}::date and ${range.to}::date
             group by a.pulse_cost_category`,
      );
      for (const row of rows) amounts.set(row.category, Number(row.cents));
    }
    const byCategory = COMPANY_COST_CATEGORIES.map((category) => ({
      category,
      cents: shown ? (amounts.get(category) ?? 0) : null,
    }));
    return {
      available: true,
      moneyHidden: !shown,
      from: range.from,
      to: range.to,
      totalCents: shown ? byCategory.reduce((sum, row) => sum + (row.cents ?? 0), 0) : null,
      byCategory,
      path: '/reports/overhead',
    };
  } catch {
    return unavailable('error');
  }
}

/** The switcher badge: approvals waiting for this person, promises missed, sync problems. */
export async function getAttentionCount(
  db: BridgeExecutor,
  who: LedgerReader,
): Promise<LedgerAttention | LedgerUnavailable> {
  try {
    const opened = await open(db, who);
    if (!('access' in opened)) return opened;
    const { access } = opened;
    const approves = access.rights.includes('bill:approve') || access.rights.includes('expense:approve');
    const collections = access.rights.includes('collections:manage');
    const leads = access.rights.includes('writeoff:approve');
    const sync = access.rights.includes('sync:manage');
    const row = await queryOne<{
      bills: number;
      expenses: number;
      write_offs: number;
      promises: number;
      sync: number;
    }>(
      db,
      sql`select
            (select count(*)::int from ledger.bills where org_id = ${who.orgId}::uuid and status = 'draft' and approval_requested_at is not null and deleted_at is null and approver_id = ${who.userId}::uuid) as bills,
            (select count(*)::int from ledger.expenses where org_id = ${who.orgId}::uuid and status = 'submitted' and deleted_at is null and approver_id = ${who.userId}::uuid) as expenses,
            (select count(*)::int from ledger.write_offs where org_id = ${who.orgId}::uuid and status = 'waiting_approval') as write_offs,
            (select count(*)::int from ledger.promises where org_id = ${who.orgId}::uuid and status = 'missed' and resolved_at > now() - interval '30 days') as promises,
            (select count(*)::int from ledger.sync_queue where org_id = ${who.orgId}::uuid and parked_at is not null) as sync`,
    );
    const approvals =
      (approves ? toCount(row?.bills) + toCount(row?.expenses) : 0) + (leads ? toCount(row?.write_offs) : 0);
    const promisesMissed = collections ? toCount(row?.promises) : 0;
    const syncProblems = sync ? toCount(row?.sync) : 0;
    return {
      available: true,
      approvals,
      promisesMissed,
      syncProblems,
      total: approvals + promisesMissed + syncProblems,
    };
  } catch {
    return unavailable('error');
  }
}

/**
 * The counts behind the Portal guide's Ledger steps (SPEC 10). A system read: no person, no money.
 * Null when Ledger is not here or the read failed; the guide then shows each step as to do.
 */
export async function getSetupSignals(db: BridgeExecutor, orgId: string): Promise<LedgerSetupSignals | null> {
  if (!isUuid(orgId)) return null;
  try {
    const availability = await ledgerAvailability(db);
    if (!availability.available) return null;
    const row = await queryOne<{
      customers: number;
      invoices: number;
      bills: number;
      bank: number;
      books: number;
    }>(
      db,
      sql`select
            ((select count(*) from ledger.customer_profiles where org_id = ${orgId}::uuid)
              + (select count(*) from ledger.customer_profiles where org_id = ${orgId}::uuid and cardinality(billing_emails) > 0))::int as customers,
            (select count(*)::int from ledger.invoices where org_id = ${orgId}::uuid and kind = 'invoice' and status <> 'draft' and not is_sample and deleted_at is null) as invoices,
            (select count(*)::int from ledger.bills where org_id = ${orgId}::uuid and not is_sample and deleted_at is null) as bills,
            (select count(*)::int from ledger.bank_imports where org_id = ${orgId}::uuid) as bank,
            (select count(*)::int from ledger.sync_connections where org_id = ${orgId}::uuid and status = 'connected') as books`,
    );
    if (!row) return null;
    return {
      customers: toCount(row.customers),
      sentInvoices: toCount(row.invoices),
      bills: toCount(row.bills),
      bankImports: toCount(row.bank),
      booksConnected: toCount(row.books) > 0,
    };
  } catch {
    return null;
  }
}

/**
 * Customers whose oldest open invoice is at least `minDays` past due, oldest first (SPEC 9.6, the
 * CRM trigger on CRM's own cron). A system read: no person, so days and counts only, never an
 * amount. At most 1000 customers. Never throws.
 */
export async function getPastDueCustomers(
  db: BridgeExecutor,
  orgId: string,
  input: { readonly minDays: number },
): Promise<PastDueCustomers | LedgerUnavailable> {
  if (!isUuid(orgId)) return unavailable('error');
  const minDays = Math.min(Math.max(Math.trunc(Number.isFinite(input.minDays) ? input.minDays : 1), 1), 3650);
  try {
    const availability = await ledgerAvailability(db);
    if (!availability.available) return unavailable(availability.reason);
    const rows = await query<{ customer_id: string; days: number; past_due: number }>(
      db,
      sql`with today as (select ${todaySql(orgId)} as d)
          select i.customer_id::text as customer_id, max((select d from today) - i.due_date)::int as days, count(*)::int as past_due
            from ledger.invoices i
           where i.org_id = ${orgId}::uuid and i.kind = 'invoice' and i.status in ('sent', 'partially_paid')
             and i.deleted_at is null and i.balance_cents > 0 and i.due_date is not null
             and i.due_date < (select d from today)
           group by i.customer_id
          having max((select d from today) - i.due_date) >= ${minDays}
           order by days desc, customer_id
           limit 1000`,
    );
    return {
      available: true,
      customers: rows.map((row) => ({
        coreCustomerId: row.customer_id,
        daysPastDue: toCount(row.days),
        pastDueCount: toCount(row.past_due),
      })),
    };
  } catch {
    return unavailable('error');
  }
}

/**
 * CRM account items that are Ledger customers by Ledger's own pointer
 * (`customer_profiles.crm_account_item_id`, set when Ledger turns a CRM account into a customer):
 * item id to core customer id. The CRM adds its own `crm.customer_links` on top. At most 2000 ids
 * per read; bad ids are dropped. A system read of ids only, never money. Never throws.
 */
export async function customersForCrmItems(
  db: BridgeExecutor,
  orgId: string,
  input: { readonly itemIds: readonly string[] },
): Promise<CrmItemCustomers | LedgerUnavailable> {
  if (!isUuid(orgId)) return unavailable('error');
  const ids = [...new Set(input.itemIds.filter(isUuid))].slice(0, 2000);
  try {
    const availability = await ledgerAvailability(db);
    if (!availability.available) return unavailable(availability.reason);
    if (ids.length === 0) return { available: true, byItem: {} };
    const rows = await query<{ item_id: string; customer_id: string }>(
      db,
      sql`select p.crm_account_item_id::text as item_id, p.customer_id::text as customer_id from ledger.customer_profiles p
           where p.org_id = ${orgId}::uuid and p.crm_account_item_id::text in ${list(ids)}`,
    );
    return { available: true, byItem: Object.fromEntries(rows.map((row) => [row.item_id, row.customer_id])) };
  } catch {
    return unavailable('error');
  }
}

/**
 * Which of these WMS bills Ledger holds (F-125, owner review OR-75: a bill is invoiced in one place
 * only): a live draft or invoice made from the bill (`wms:bill:<id>`, not deleted, not void). WMS
 * asks before it exports a bill to an outside accounting system. It answers for the organization
 * whatever the asker's Ledger role or plan, because a bill Ledger holds is billed there either way,
 * so it carries only whether the invoice is still a draft: no number, status or amount. At most 1000
 * ids per read; bad ids are dropped.
 *
 * Runs in a savepoint, so a failed read never aborts the caller's transaction. Never throws: a
 * database without Ledger answers `not_installed` (Ledger holds nothing), a failed read answers
 * `error`, and the caller must then refuse the export.
 */
export async function wmsBillsInLedger(
  db: BridgeExecutor,
  orgId: string,
  billIds: readonly string[],
): Promise<WmsBillsInLedger | LedgerUnavailable> {
  if (!isUuid(orgId)) return unavailable('error');
  const ids = [...new Set(billIds.map((id) => id.trim().toLowerCase()).filter(isUuid))].slice(0, 1000);
  try {
    return await db.transaction(async (sp) => {
      const present = await queryOne<{ ok: boolean }>(
        sp,
        sql`select to_regclass('ledger.invoices') is not null as ok`,
      );
      if (present?.ok !== true) return unavailable('not_installed');
      if (ids.length === 0) return { available: true, held: {} };
      // Every Ledger path that invoices a WMS bill makes the invoice with source 'wms' and source_ref
      // 'wms:bill:<id>' (apps/ledger wms-bills.ts). A new path that ties a bill to an invoice only
      // through ledger.invoice_sources must be read here too, or it would not stop an export.
      const rows = await query<{ source_ref: string; draft: boolean }>(
        sp,
        sql`select i.source_ref, (i.status = 'draft') as draft from ledger.invoices i
             where i.org_id = ${orgId}::uuid and i.source = 'wms' and i.deleted_at is null and i.status <> 'void'
               and i.source_ref in ${list(ids.map((id) => `wms:bill:${id}`))}`,
      );
      const held: Record<string, WmsBillsInLedger['held'][string]> = {};
      for (const row of rows) held[row.source_ref.slice('wms:bill:'.length)] = { draft: row.draft === true };
      return { available: true as const, held };
    });
  } catch {
    return unavailable('error');
  }
}
