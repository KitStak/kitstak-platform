/**
 * What Settings, Accounting tool shows (docs/ledger/SPEC.md 6, 8): the connection, what waits and
 * what went, problems in plain words, conflicts with both versions side by side, what was made in
 * QuickBooks, the totals check per month, and recent runs. Also the small reads other screens use
 * (the sync chip on a document, Home's Needs you, the close step).
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { buildSyncDoc } from '@/server/sync/docs';
import { getProvider, qboReadiness, type ServerReadiness } from '@/server/sync/registry';
import { isDocType, type SyncDoc } from '@/server/sync/types';
import { isPayableSync, seesPayables } from './payables-view';
import { latestParity, type ParityState } from './sync-parity';
import { loadConnection, PROVIDER, type ConnectionStatus } from './sync-core';
import type { DomainContext } from './_shared';

export const LOCAL_WORDS: Readonly<Record<string, string>> = {
  invoice: 'Invoice',
  credit_note: 'Credit note',
  payment: 'Payment',
  refund: 'Refund',
  credit_application: 'Credit applied',
  deposit: 'Deposit',
  write_off: 'Write off',
  bill: 'Bill',
  vendor_credit: 'Vendor credit',
  bill_payment: 'Bill payment',
  vendor_credit_application: 'Vendor credit applied',
  expense: 'Expense',
  reimbursement: 'Expense paid with own money',
  reimbursement_payment: 'Paid people back',
  transfer: 'Transfer',
  accrual: 'Accrual',
  accrual_reversal: 'Accrual reversal',
  manual: 'Journal entry',
  payroll: 'Payroll entry',
};

/** Where a Ledger record opens. */
async function hrefOf(ctx: DomainContext, localType: string, localId: string): Promise<string | null> {
  switch (localType) {
    case 'invoice':
    case 'credit_note':
      return `/invoices/${localId}`;
    case 'payment':
    case 'refund':
      return `/payments/${localId}`;
    case 'bill':
    case 'vendor_credit':
      return `/bills/${localId}`;
    case 'expense':
    case 'reimbursement':
      return `/expenses/${localId}`;
    case 'deposit':
      return '/payments?tab=deposits';
    case 'transfer':
      return '/bank';
    case 'bill_payment':
    case 'vendor_credit_application':
      return '/bills?tab=paid';
    case 'credit_application':
      return '/invoices?tab=credit_notes';
    default: {
      const found = await db.execute<{ number: string }>(
        sql`select number from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and source_type = ${localType} and (source_id = ${localId}::uuid or (source_id is null and id = ${localId}::uuid)) order by posting_seq limit 1`,
      );
      return found.rows[0] ? `/journal/${found.rows[0].number}` : '/journal';
    }
  }
}

export interface ProblemRow {
  readonly localType: string;
  readonly localId: string;
  readonly what: string;
  readonly label: string;
  readonly date: string | null;
  readonly error: string;
  readonly attempts: number;
  readonly parked: boolean;
  readonly nextTryAt: string | null;
  readonly href: string | null;
}

export interface VersionView {
  readonly date: string | null;
  readonly party: string | null;
  readonly totalCents: string | null;
  readonly lines: readonly { readonly text: string; readonly cents: string }[];
}

export interface ConflictRow {
  readonly id: string;
  readonly kind: 'changed_in_remote' | 'deleted_in_remote';
  readonly label: string;
  readonly what: string;
  readonly seenAt: string;
  readonly href: string | null;
  readonly ledger: VersionView | null;
  readonly remote: VersionView | null;
}

export interface MadeRow {
  readonly id: string;
  readonly remoteType: string;
  readonly label: string;
  readonly date: string | null;
  readonly amountCents: string | null;
  readonly seenAt: string;
}

export interface SentRow {
  readonly localType: string;
  readonly what: string;
  readonly label: string;
  readonly date: string | null;
  readonly status: string;
  readonly at: string | null;
  readonly note: string | null;
  readonly href: string | null;
}

export interface MonthRow {
  readonly month: string;
  readonly waiting: number;
  readonly failed: number;
  readonly sent: number;
  readonly parity: ParityState | null;
}

export interface AccountingPage {
  readonly readiness: ServerReadiness;
  readonly status: ConnectionStatus | 'never';
  readonly companyName: string | null;
  readonly realmId: string | null;
  readonly startDate: string | null;
  readonly taxMode: 'item_liability' | 'clearing_journal';
  readonly mappedAt: string | null;
  readonly lastOkAt: string | null;
  readonly lastError: string | null;
  readonly cdcCheckedAt: string | null;
  readonly pendingCompanyName: string | null;
  readonly counts: {
    readonly waiting: number;
    readonly retrying: number;
    readonly parked: number;
    readonly conflicts: number;
    readonly made: number;
    readonly synced: number;
    readonly stopped: number;
  };
  readonly problems: readonly ProblemRow[];
  readonly conflicts: readonly ConflictRow[];
  readonly made: readonly MadeRow[];
  readonly sent: readonly SentRow[];
  readonly stopped: readonly SentRow[];
  readonly months: readonly MonthRow[];
  readonly runs: readonly {
    readonly at: string;
    readonly pushed: number;
    readonly failed: number;
    readonly skipped: number;
  }[];
}

const money = (cents: bigint | null): string | null => (cents === null ? null : cents.toString());

async function partyName(ctx: DomainContext, doc: SyncDoc): Promise<string | null> {
  const customerId = 'customerId' in doc ? doc.customerId : null;
  const vendorId = 'vendorId' in doc ? doc.vendorId : null;
  if (customerId)
    return (
      (
        await db.execute<{ name: string }>(
          sql`select name from core.customers where org_id = ${ctx.orgId}::uuid and id = ${customerId}::uuid`,
        )
      ).rows[0]?.name ?? null
    );
  if (vendorId)
    return (
      (
        await db.execute<{ name: string }>(
          sql`select name from core.vendors where org_id = ${ctx.orgId}::uuid and id = ${vendorId}::uuid`,
        )
      ).rows[0]?.name ?? null
    );
  return null;
}

async function ledgerVersion(ctx: DomainContext, doc: SyncDoc | null): Promise<VersionView | null> {
  if (!doc) return null;
  const names = new Map(
    (
      await db.execute<{ id: string; label: string }>(
        sql`select id, number || ' ' || name as label from ledger.accounts where org_id = ${ctx.orgId}::uuid`,
      )
    ).rows.map((row) => [row.id, row.label]),
  );
  let lines: { text: string; cents: string }[] = [];
  let total: bigint | null = null;
  switch (doc.kind) {
    case 'sale':
      lines = [
        ...doc.lines.map((line) => ({
          text: line.description ?? names.get(line.accountId) ?? 'Line',
          cents: line.amountCents.toString(),
        })),
        ...doc.taxLines.map((tax) => ({
          text: `Sales tax: ${tax.rateName}`,
          cents: tax.amountCents.toString(),
        })),
      ];
      total = doc.totalCents;
      break;
    case 'vendor_doc':
    case 'purchase':
      lines = doc.lines.map((line) => ({
        text: line.description ?? names.get(line.accountId) ?? 'Line',
        cents: line.amountCents.toString(),
      }));
      total = doc.totalCents;
      break;
    case 'customer_payment':
    case 'vendor_payment':
      total = doc.amountCents;
      lines = doc.links.map((link) => ({
        text: LOCAL_WORDS[link.target.localType] ?? 'Linked',
        cents: link.amountCents.toString(),
      }));
      break;
    case 'journal':
      lines = doc.lines.map((line) => ({
        text: `${names.get(line.accountId) ?? 'Account'} ${line.debitCents > BigInt(0) ? 'debit' : 'credit'}`,
        cents: (line.debitCents > BigInt(0) ? line.debitCents : line.creditCents).toString(),
      }));
      break;
    case 'transfer':
    case 'write_off':
      total = doc.amountCents;
      break;
    case 'deposit':
      total =
        doc.payments.reduce((sum, link) => sum + link.amountCents, BigInt(0)) -
        doc.fees.reduce((sum, fee) => sum + fee.amountCents, BigInt(0));
      break;
  }
  return { date: doc.date, party: await partyName(ctx, doc), totalCents: money(total), lines };
}

function remoteVersion(remoteType: string, payload: Record<string, unknown>): VersionView | null {
  if (Object.keys(payload).length === 0) return null;
  const summary = getProvider(PROVIDER).summarize(remoteType, payload);
  const raw = Array.isArray(payload.Line) ? (payload.Line as Record<string, unknown>[]) : [];
  const lines = raw
    .filter((line) => line.DetailType !== 'SubTotalLineDetail')
    .map((line) => {
      const detail = (line.SalesItemLineDetail ??
        line.AccountBasedExpenseLineDetail ??
        line.JournalEntryLineDetail ??
        {}) as Record<string, { name?: string } | string>;
      const named =
        (detail.ItemRef as { name?: string } | undefined)?.name ??
        (detail.AccountRef as { name?: string } | undefined)?.name;
      const amount = typeof line.Amount === 'number' ? BigInt(Math.round(line.Amount * 100)) : BigInt(0);
      return { text: String(line.Description ?? named ?? 'Line'), cents: amount.toString() };
    });
  return { date: summary.date, party: summary.partyName, totalCents: money(summary.amountCents), lines };
}

/** Everything the Accounting tool page shows. */
export const accountingPage = scoped(async function accountingPage(
  ctx: DomainContext,
): Promise<AccountingPage> {
  const connection = await loadConnection(db, ctx);
  // Without `ap:read` the counts stay and the rows about bills, vendors and payments out are left out.
  const payables = await seesPayables(ctx);
  const shown = (localType: SQL) => (payables ? sql`` : sql`and not ${isPayableSync(localType)}`);
  const readiness = qboReadiness();
  const counts = await db.execute<{
    waiting: number;
    retrying: number;
    parked: number;
    conflicts: number;
    made: number;
    synced: number;
    stopped: number;
  }>(
    sql`select
          (select count(*)::int from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is null) as waiting,
          (select count(*)::int from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is null and attempts > 0) as retrying,
          (select count(*)::int from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is not null) as parked,
          (select count(*)::int from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open' and kind <> 'made_in_remote') as conflicts,
          (select count(*)::int from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open' and kind = 'made_in_remote') as made,
          (select count(*)::int from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'synced' and remote_id is not null) as synced,
          (select count(*)::int from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and stopped_at is not null) as stopped`,
  );
  const problemRows = await db.execute<{
    local_type: string;
    local_id: string;
    label: string | null;
    doc_date: string | null;
    last_error: string | null;
    attempts: number;
    parked: boolean;
    next_try_at: string | null;
  }>(
    sql`select q.local_type, q.local_id, o.label, q.doc_date::text, q.last_error, q.attempts, q.parked_at is not null as parked, q.next_try_at::text
          from ledger.sync_queue q left join ledger.sync_objects o on o.org_id = q.org_id and o.provider = q.provider and o.local_type = q.local_type and o.local_id = q.local_id
         where q.org_id = ${ctx.orgId}::uuid and q.provider = ${PROVIDER} and (q.parked_at is not null or q.attempts > 0) ${shown(sql`q.local_type`)}
         order by q.parked_at is null, q.doc_date limit 100`,
  );
  const problems: ProblemRow[] = [];
  for (const row of problemRows.rows) {
    let label = row.label;
    if (!label && isDocType(row.local_type))
      label = (await buildSyncDoc(db, ctx, row.local_type, row.local_id).catch(() => null))?.label ?? null;
    problems.push({
      localType: row.local_type,
      localId: row.local_id,
      what: LOCAL_WORDS[row.local_type] ?? row.local_type,
      label: label ?? LOCAL_WORDS[row.local_type] ?? 'Record',
      date: row.doc_date,
      error: row.last_error ?? 'It did not go through.',
      attempts: row.attempts,
      parked: row.parked,
      nextTryAt: row.parked ? null : row.next_try_at,
      href: await hrefOf(ctx, row.local_type, row.local_id),
    });
  }
  const changeRows = await db.execute<{
    id: string;
    kind: string;
    remote_type: string;
    local_type: string | null;
    local_id: string | null;
    label: string | null;
    doc_date: string | null;
    amount_cents: string | null;
    seen_at: string;
    payload: Record<string, unknown>;
  }>(
    sql`select id, kind, remote_type, local_type, local_id, label, doc_date::text, amount_cents::text, seen_at::text, payload from ledger.remote_changes
         where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open'
           ${payables ? sql`` : sql`and case when local_type is null then remote_type in ('Invoice', 'Payment') else not ${isPayableSync(sql`local_type`)} end`}
         order by seen_at desc limit 100`,
  );
  const conflicts: ConflictRow[] = [];
  const made: MadeRow[] = [];
  for (const row of changeRows.rows) {
    if (row.kind === 'made_in_remote') {
      made.push({
        id: row.id,
        remoteType: row.remote_type,
        label: row.label ?? row.remote_type,
        date: row.doc_date,
        amountCents: row.amount_cents,
        seenAt: row.seen_at,
      });
      continue;
    }
    const doc =
      row.local_type && row.local_id && isDocType(row.local_type)
        ? await buildSyncDoc(db, ctx, row.local_type, row.local_id).catch(() => null)
        : null;
    conflicts.push({
      id: row.id,
      kind: row.kind as ConflictRow['kind'],
      label: row.label ?? doc?.label ?? row.remote_type,
      what: LOCAL_WORDS[row.local_type ?? ''] ?? row.remote_type,
      seenAt: row.seen_at,
      href: row.local_type && row.local_id ? await hrefOf(ctx, row.local_type, row.local_id) : null,
      ledger: await ledgerVersion(ctx, doc),
      remote: row.kind === 'deleted_in_remote' ? null : remoteVersion(row.remote_type, row.payload ?? {}),
    });
  }
  const sentRows = await db.execute<{
    local_type: string;
    local_id: string;
    label: string | null;
    doc_date: string | null;
    status: string;
    last_pushed_at: string | null;
    stop_note: string | null;
    stopped: boolean;
  }>(
    sql`(select local_type, local_id, label, doc_date::text, status, last_pushed_at::text, stop_note, false as stopped from ledger.sync_objects
          where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and last_pushed_at is not null and doc_date is not null ${shown(sql`local_type`)} order by last_pushed_at desc limit 25)
        union all
        (select local_type, local_id, label, doc_date::text, status, stopped_at::text, stop_note, true from ledger.sync_objects
          where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and stopped_at is not null ${shown(sql`local_type`)} order by stopped_at desc limit 50)`,
  );
  const sent: SentRow[] = [];
  const stopped: SentRow[] = [];
  for (const row of sentRows.rows) {
    const entry = {
      localType: row.local_type,
      what: LOCAL_WORDS[row.local_type] ?? row.local_type,
      label: row.label ?? LOCAL_WORDS[row.local_type] ?? 'Record',
      date: row.doc_date,
      status: row.status,
      at: row.last_pushed_at,
      note: row.stop_note,
      href: await hrefOf(ctx, row.local_type, row.local_id),
    };
    (row.stopped ? stopped : sent).push(entry);
  }
  const monthRows = await db.execute<{ month: string; waiting: number; failed: number; sent: number }>(
    sql`with months as (
          select to_char(m, 'YYYY-MM') as month from generate_series(
            date_trunc('month', coalesce((select start_date from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}), now()::date)),
            date_trunc('month', now()), interval '1 month') m)
        select m.month,
               (select count(*)::int from ledger.sync_queue q where q.org_id = ${ctx.orgId}::uuid and q.provider = ${PROVIDER} and q.parked_at is null and to_char(q.doc_date, 'YYYY-MM') = m.month) as waiting,
               (select count(*)::int from ledger.sync_queue q where q.org_id = ${ctx.orgId}::uuid and q.provider = ${PROVIDER} and q.parked_at is not null and to_char(q.doc_date, 'YYYY-MM') = m.month) as failed,
               (select count(*)::int from ledger.sync_objects o where o.org_id = ${ctx.orgId}::uuid and o.provider = ${PROVIDER} and o.status = 'synced' and o.last_pushed_at is not null and to_char(o.doc_date, 'YYYY-MM') = m.month) as sent
          from months m order by m.month desc limit 24`,
  );
  const months: MonthRow[] = [];
  for (const row of monthRows.rows) months.push({ ...row, parity: await latestParity(ctx, row.month) });
  const runs = await db.execute<{ at: string; pushed: number; failed: number; skipped: number }>(
    sql`select started_at::text as at, pushed, failed, skipped from ledger.sync_runs where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} order by started_at desc limit 10`,
  );
  return {
    readiness,
    status: connection?.status ?? 'never',
    companyName: connection?.companyName ?? null,
    realmId: connection?.realmId ?? null,
    startDate: connection?.startDate ?? null,
    taxMode: connection?.taxMode ?? 'item_liability',
    mappedAt: connection?.mappedAt ?? null,
    lastOkAt: connection?.lastOkAt ?? null,
    lastError: connection?.lastError ?? null,
    cdcCheckedAt: connection?.cdcCheckedAt ?? null,
    pendingCompanyName: connection?.pendingCompanyName ?? null,
    counts: counts.rows[0]!,
    problems,
    conflicts,
    made,
    sent,
    stopped,
    months,
    runs: runs.rows,
  };
});

export interface SyncChip {
  readonly status: 'synced' | 'waiting' | 'failed' | 'conflict' | 'stopped' | 'skipped';
  readonly words: string;
}

/** The sync chip on a document page, or null when no accounting tool is connected. */
export const syncChipFor = scoped(async function syncChipFor(
  ctx: DomainContext,
  localType: string,
  localId: string,
): Promise<SyncChip | null> {
  const found = await db.execute<{
    connected: boolean;
    status: string | null;
    stopped: boolean;
    waiting: boolean;
    parked: boolean;
    last_pushed_at: string | null;
    last_error: string | null;
  }>(
    sql`select exists (select 1 from ledger.sync_connections c where c.org_id = ${ctx.orgId}::uuid and c.provider = ${PROVIDER} and c.status <> 'disconnected') as connected,
               o.status, o.stopped_at is not null as stopped, o.last_pushed_at::text, o.last_error,
               exists (select 1 from ledger.sync_queue q where q.org_id = ${ctx.orgId}::uuid and q.provider = ${PROVIDER} and q.local_type = ${localType} and q.local_id = ${localId}::uuid and q.parked_at is null) as waiting,
               exists (select 1 from ledger.sync_queue q where q.org_id = ${ctx.orgId}::uuid and q.provider = ${PROVIDER} and q.local_type = ${localType} and q.local_id = ${localId}::uuid and q.parked_at is not null) as parked
          from (select 1) one
          left join ledger.sync_objects o on o.org_id = ${ctx.orgId}::uuid and o.provider = ${PROVIDER} and o.local_type = ${localType} and o.local_id = ${localId}::uuid`,
  );
  const row = found.rows[0];
  if (!row?.connected) return null;
  if (row.stopped) return { status: 'stopped', words: 'Kept as it is in QuickBooks' };
  if (row.status === 'conflict')
    return { status: 'conflict', words: 'Changed in QuickBooks: decide which to keep' };
  if (row.parked) return { status: 'failed', words: 'Did not go to QuickBooks' };
  if (row.waiting)
    return {
      status: 'waiting',
      words: row.status === 'failed' ? 'Trying QuickBooks again' : 'Waiting to go to QuickBooks',
    };
  if (row.status === 'synced') return { status: 'synced', words: 'In QuickBooks' };
  if (row.status === 'skipped')
    return {
      status: 'skipped',
      words: row.last_error?.startsWith('Already') ? 'Already in QuickBooks' : 'Not sent to QuickBooks',
    };
  return null;
});

/** Problems for Home's Needs you and the app badge: parked rows, open conflicts, made in QuickBooks, a sign in to redo. */
export const syncAttention = scoped(async function syncAttention(ctx: DomainContext): Promise<{
  readonly parked: number;
  readonly conflicts: number;
  readonly made: number;
  readonly reconnect: boolean;
}> {
  const found = await db.execute<{ parked: number; conflicts: number; made: number; reconnect: boolean }>(
    sql`select (select count(*)::int from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is not null) as parked,
               (select count(*)::int from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open' and kind <> 'made_in_remote') as conflicts,
               (select count(*)::int from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open' and kind = 'made_in_remote') as made,
               exists (select 1 from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'needs_reconnect') as reconnect`,
  );
  return found.rows[0] ?? { parked: 0, conflicts: 0, made: 0, reconnect: false };
});
