/**
 * The close checklist steps for one month (docs/ledger/SPEC.md 4.11), read live. Each step says
 * `done`, `blocked`, `warning` or `na`, one plain sentence, the records in the way (with a link to
 * fix each) and where to go. The Ledger steps take an executor, so the close re checks them inside
 * its own transaction; the sibling steps (WMS, Pulse) are read before it, fail soft.
 *
 * Bank accounts are checked from the month of their first statement line in Ledger: a month that
 * ended before an account's first statement has nothing to match there (not needed). An account
 * with no statement at all is a warning to look at, so a shop that never brings statements in can
 * still close once someone says they checked.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { CLOSE_STEPS } from '@/features/close/months';
import { monthEnd } from '@/lib/calc/accrual';
import type { CloseStepKey, StepStatus, Tick } from '@/lib/calc/close';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { orgSiblingLevel } from '@/server/entitlements';
import { pulseMonthState, type PulseMonthState } from './pulse-jobs';
import { wmsBillsNotInvoiced, type WmsBillNotInvoiced } from './wms-purchase-orders';
import type { DomainContext } from './_shared';

export interface StepItem {
  readonly label: string;
  readonly detail: string | null;
  readonly href: string | null;
}

export interface CloseStepView {
  readonly key: CloseStepKey;
  readonly title: string;
  /** How the step stops a close: it must clear, it needs a tick, or it is a warning. */
  readonly kind: 'blocks' | 'tick' | 'warning';
  readonly status: StepStatus;
  readonly summary: string;
  readonly items: readonly StepItem[];
  readonly fixHref: string | null;
  readonly fixLabel: string | null;
  readonly ticked: Tick | null;
}

export interface AccrualReviewState {
  readonly rows: readonly {
    readonly customerId: string | null;
    readonly label: string;
    readonly earnedCents: string;
    readonly billedCents: string;
  }[];
  readonly totalCents: string;
  readonly note: string | null;
  readonly by: string | null;
  readonly name: string;
  readonly at: string;
}

/** What the sibling apps say about the month, read before the close transaction. */
export interface SiblingFacts {
  readonly wms: readonly WmsBillNotInvoiced[] | null;
  readonly pulse: PulseMonthState | null;
  readonly pulseUrl: string;
  /**
   * Pulse is in the plan but view only (CR-4): its month is not part of this close, so Ledger closes
   * alone and leaves the Pulse month as it is. Absent reads as false.
   */
  readonly pulseViewOnly?: boolean;
}

/** "2 entries with no labor rate and 1 day with units and no hours", or null when Pulse is clear. */
export function pulseLeftWords(pulse: {
  readonly entriesNeedingRate: number;
  readonly daysWithUnitsNoHours: number;
  readonly changesWaiting: number;
}): string | null {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  if (pulse.entriesNeedingRate > 0)
    parts.push(n(pulse.entriesNeedingRate, 'entry with no labor rate', 'entries with no labor rate'));
  if (pulse.daysWithUnitsNoHours > 0)
    parts.push(n(pulse.daysWithUnitsNoHours, 'day with units and no hours', 'days with units and no hours'));
  if (pulse.changesWaiting > 0)
    parts.push(
      n(
        pulse.changesWaiting,
        'change from other apps not taken in yet',
        'changes from other apps not taken in yet',
      ),
    );
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export const siblingFacts = scoped(async function siblingFacts(
  ctx: DomainContext,
  month: string,
  pulseUrl: string,
): Promise<SiblingFacts> {
  const [wms, pulse, pulseRead] = await Promise.all([
    wmsBillsNotInvoiced(ctx, month),
    pulseMonthState(ctx, month),
    orgSiblingLevel(ctx.orgId, ...integration('ledger.pulse.close', 'read')),
  ]);
  return { wms, pulse, pulseUrl, pulseViewOnly: pulse === null && pulseRead === 'read_only' };
});

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const titleOf = (key: CloseStepKey): string => CLOSE_STEPS.find((step) => step.key === key)?.title ?? key;

function step(
  key: CloseStepKey,
  kind: CloseStepView['kind'],
  status: StepStatus,
  summary: string,
  extra: Partial<Pick<CloseStepView, 'items' | 'fixHref' | 'fixLabel'>> = {},
  ticks: Readonly<Record<string, Tick>> = {},
): CloseStepView {
  return {
    key,
    title: titleOf(key),
    kind,
    status,
    summary,
    items: extra.items ?? [],
    fixHref: extra.fixHref ?? null,
    fixLabel: extra.fixLabel ?? null,
    ticked: status === 'warning' ? (ticks[key] ?? null) : null,
  };
}

type BankRow = {
  id: string;
  name: string;
  kind: 'bank' | 'card';
  first_line: string | null;
  unmatched: number;
  reconciled_to: string | null;
};

/** Every step for `month`, in checklist order. `ticks` are the warnings already ticked; `accrual` the saved review. */
export const closeSteps = scoped(async function closeSteps(
  exec: Executor,
  ctx: DomainContext,
  month: string,
  input: {
    readonly ticks: Readonly<Record<string, Tick>>;
    readonly accrual: AccrualReviewState | null;
    readonly siblings: SiblingFacts;
  },
): Promise<readonly CloseStepView[]> {
  const start = `${month}-01`;
  const end = monthEnd(month);
  const org = ctx.orgId;
  const [bank, invoices, bills, expenses, payroll, sync] = await Promise.all([
    exec.execute<BankRow>(
      sql`select ba.id, ba.name, ba.kind,
                 (select min(l.posted_on)::text from ledger.bank_lines l where l.org_id = ba.org_id and l.bank_account_id = ba.id) as first_line,
                 (select count(*)::int from ledger.bank_lines l where l.org_id = ba.org_id and l.bank_account_id = ba.id and l.status = 'unmatched'
                     and l.posted_on between ${start}::date and ${end}::date) as unmatched,
                 (select max(r.statement_end_date)::text from ledger.reconciliations r where r.org_id = ba.org_id and r.bank_account_id = ba.id and r.status = 'finished') as reconciled_to
            from ledger.bank_accounts ba where ba.org_id = ${org}::uuid and ba.archived_at is null order by ba.kind, ba.name`,
    ),
    exec.execute<{ id: string; kind: string; customer: string; total: string; issue_date: string }>(
      sql`select i.id, i.kind, c.name as customer, i.total_cents::text as total, i.issue_date::text
            from ledger.invoices i join core.customers c on c.id = i.customer_id
           where i.org_id = ${org}::uuid and i.status = 'draft' and i.deleted_at is null and i.issue_date between ${start}::date and ${end}::date
           order by i.issue_date, c.name limit 50`,
    ),
    exec.execute<{ id: string; number: string | null; vendor: string; total: string; waiting: boolean }>(
      sql`select b.id, b.number, v.name as vendor, b.total_cents::text as total, b.approval_requested_at is not null as waiting
            from ledger.bills b join core.vendors v on v.id = b.vendor_id
           where b.org_id = ${org}::uuid and b.status = 'draft' and b.deleted_at is null and b.bill_date between ${start}::date and ${end}::date
           order by b.bill_date, v.name limit 50`,
    ),
    exec.execute<{
      id: string;
      number: string | null;
      merchant: string | null;
      total: string;
      who: string | null;
    }>(
      sql`select x.id, x.number, x.merchant, x.amount_cents::text as total, u.name as who
            from ledger.expenses x left join core."user" u on u.id = x.submitted_by
           where x.org_id = ${org}::uuid and x.status = 'submitted' and x.deleted_at is null and x.spent_on between ${start}::date and ${end}::date
           order by x.spent_on limit 50`,
    ),
    exec.execute<{ n: number }>(
      sql`select count(distinct e.id)::int as n from ledger.journal_entries e
           where e.org_id = ${org}::uuid and e.period_month = ${start}::date and e.reverses_entry_id is null
             and (e.source_type = 'payroll' or exists (select 1 from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
                                                        where l.org_id = e.org_id and l.entry_id = e.id and a.subtype = 'payroll'))`,
    ),
    exec.execute<{
      connected: boolean;
      waiting: number;
      failed: number;
      conflicts: number;
      parity: 'none' | 'pass' | 'fail' | 'stale';
      differences: number;
      before_start: boolean;
    }>(
      sql`with p as (select checked_at, matches, jsonb_array_length(differences) as differences from ledger.sync_parity
                      where org_id = ${org}::uuid and period_month = ${start}::date order by checked_at desc limit 1)
          select exists (select 1 from ledger.sync_connections c where c.org_id = ${org}::uuid and c.status in ('connected', 'needs_reconnect', 'paused')) as connected,
                 exists (select 1 from ledger.sync_connections c where c.org_id = ${org}::uuid and c.start_date > ${end}::date) as before_start,
                 (select count(*)::int from ledger.sync_queue q where q.org_id = ${org}::uuid and q.parked_at is null and q.doc_date between ${start}::date and ${end}::date) as waiting,
                 (select count(*)::int from ledger.sync_queue q where q.org_id = ${org}::uuid and q.parked_at is not null and q.doc_date between ${start}::date and ${end}::date) as failed,
                 (select count(*)::int from ledger.sync_objects o where o.org_id = ${org}::uuid and o.status = 'conflict' and o.doc_date between ${start}::date and ${end}::date) as conflicts,
                 coalesce((select case when not p.matches then 'fail'
                                       when exists (select 1 from ledger.sync_objects o where o.org_id = ${org}::uuid and o.last_pushed_at > p.checked_at and o.doc_date between ${start}::date and ${end}::date) then 'stale'
                                       else 'pass' end from p), 'none') as parity,
                 coalesce((select differences from p), 0) as differences`,
    ),
  ]);
  const ticks = input.ticks;
  const out: CloseStepView[] = [];

  // bank_matched
  const accounts = bank.rows.map((row) => {
    if (!row.first_line) return { row, state: 'none' as const };
    if (row.first_line > end) return { row, state: 'before' as const };
    if (row.unmatched > 0) return { row, state: 'unmatched' as const };
    if (!row.reconciled_to || row.reconciled_to < end) return { row, state: 'reconcile' as const };
    return { row, state: 'ok' as const };
  });
  const bankItems: StepItem[] = accounts
    .filter((account) => account.state !== 'ok')
    .map(({ row, state }) => ({
      label: row.name,
      detail:
        state === 'unmatched'
          ? `${plural(row.unmatched, 'line', 'lines')} dated in the month ${row.unmatched === 1 ? 'waits' : 'wait'} for a match`
          : state === 'reconcile'
            ? row.reconciled_to
              ? `Reconciled to ${formatIsoDate(row.reconciled_to)}. Reconcile to a statement dated ${formatIsoDate(end)} or later.`
              : `Not reconciled yet. Reconcile to a statement dated ${formatIsoDate(end)} or later.`
            : state === 'before'
              ? `Statements in Ledger start ${formatIsoDate(row.first_line)}, after this month. Nothing to match.`
              : 'No statement brought in yet, so nothing is matched.',
      href:
        state === 'unmatched'
          ? routes.bankAccount(row.id, 'to_match')
          : state === 'reconcile'
            ? `/bank/${row.id}/reconcile`
            : state === 'none'
              ? routes.bank()
              : null,
    }));
  const blockedBank = accounts.filter(
    (account) => account.state === 'unmatched' || account.state === 'reconcile',
  );
  if (blockedBank.length > 0) {
    const lines = blockedBank.reduce((sum, account) => sum + account.row.unmatched, 0);
    out.push(
      step(
        'bank_matched',
        'blocks',
        'blocked',
        lines > 0
          ? `${plural(lines, 'bank line', 'bank lines')} dated in the month still ${lines === 1 ? 'waits' : 'wait'} for a match.`
          : 'Reconcile each account to a statement dated on or after the month end.',
        { items: bankItems, fixHref: routes.bank(), fixLabel: 'Open Bank' },
      ),
    );
  } else if (accounts.some((account) => account.state === 'none')) {
    out.push(
      step(
        'bank_matched',
        'blocks',
        'warning',
        'Some accounts have no statement in Ledger, so nothing there is matched. Bring one in, or tick that you checked the account another way.',
        { items: bankItems, fixHref: routes.bank(), fixLabel: 'Import a statement' },
        ticks,
      ),
    );
  } else if (accounts.every((account) => account.state === 'before')) {
    out.push(
      step(
        'bank_matched',
        'blocks',
        'na',
        accounts.length === 0
          ? 'No bank or card accounts to match.'
          : 'This month is before your first statement in Ledger.',
        { items: bankItems },
      ),
    );
  } else {
    out.push(
      step(
        'bank_matched',
        'blocks',
        'done',
        'Every account is matched and reconciled through the month end.',
        { items: bankItems },
      ),
    );
  }

  // invoices_sent
  out.push(
    invoices.rows.length > 0
      ? step(
          'invoices_sent',
          'blocks',
          'blocked',
          `${plural(invoices.rows.length, 'draft is', 'drafts are')} dated in the month. Send each one, give it a later date, or delete it.`,
          {
            items: invoices.rows.map((row) => ({
              label: `${row.kind === 'credit_note' ? 'Credit note' : 'Invoice'} draft for ${row.customer}`,
              detail: `${formatCents(row.total)}, dated ${formatIsoDate(row.issue_date)}`,
              href: routes.invoice(row.id),
            })),
            fixHref: routes.invoices('drafts'),
            fixLabel: 'Open drafts',
          },
        )
      : step('invoices_sent', 'blocks', 'done', 'No invoice or credit note drafts are dated in the month.'),
  );

  // bills_entered
  out.push(
    bills.rows.length > 0
      ? step(
          'bills_entered',
          'blocks',
          'blocked',
          `${plural(bills.rows.length, 'bill is', 'bills are')} still a draft or waiting for approval. Approve, give a later date, or delete.`,
          {
            items: bills.rows.map((row) => ({
              label: `${row.number ?? 'Bill'} from ${row.vendor}`,
              detail: `${formatCents(row.total)}${row.waiting ? ', waiting for approval' : ', draft'}`,
              href: `/bills/${row.number ?? row.id}`,
            })),
            fixHref: '/bills?tab=waiting',
            fixLabel: 'Open bills',
          },
        )
      : step('bills_entered', 'blocks', 'done', 'Every bill dated in the month is approved.'),
  );

  // expenses_done
  out.push(
    expenses.rows.length > 0
      ? step(
          'expenses_done',
          'blocks',
          'blocked',
          `${plural(expenses.rows.length, 'expense waits', 'expenses wait')} for approval. Approve or send each one back.`,
          {
            items: expenses.rows.map((row) => ({
              label: `${row.number ?? 'Expense'}${row.merchant ? ` at ${row.merchant}` : ''}`,
              detail: `${formatCents(row.total)}${row.who ? ` from ${row.who}` : ''}`,
              href: `/expenses/${row.number ?? row.id}`,
            })),
            fixHref: routes.expenses('waiting'),
            fixLabel: 'Open expenses',
          },
        )
      : step('expenses_done', 'blocks', 'done', 'No expenses dated in the month wait for approval.'),
  );

  // wms_billed
  const wms = input.siblings.wms;
  if (wms === null) out.push(step('wms_billed', 'warning', 'na', 'No warehouse billing in this workspace.'));
  else if (wms.length === 0)
    out.push(
      step('wms_billed', 'warning', 'done', 'Every approved warehouse bill for the month is on an invoice.'),
    );
  else
    out.push(
      step(
        'wms_billed',
        'warning',
        'warning',
        `${plural(wms.length, 'approved warehouse bill is', 'approved warehouse bills are')} on no invoice yet.`,
        {
          items: wms.map((bill) => ({
            label: `${bill.billNumber ?? 'Warehouse bill'}${bill.clientName ? ` for ${bill.clientName}` : ''}`,
            detail: `${formatCents(bill.totalCents)}, period ending ${formatIsoDate(bill.periodEnd)}`,
            href: '/invoices/new?from=wms',
          })),
          fixHref: '/invoices/new?from=wms',
          fixLabel: 'Make invoices',
        },
        ticks,
      ),
    );

  // pulse_checks
  const pulse = input.siblings.pulse;
  if (pulse === null)
    out.push(
      step(
        'pulse_checks',
        'warning',
        'na',
        input.siblings.pulseViewOnly
          ? 'Pulse is view only for this workspace, so this month closes in Ledger alone and the Pulse month stays as it is.'
          : 'Pulse is not used in this workspace.',
      ),
    );
  else if (pulse.closed)
    out.push(
      step(
        'pulse_checks',
        'warning',
        'done',
        pulse.closedVia === 'ledger'
          ? 'Pulse was closed with this month.'
          : 'Pulse has closed this month too.',
      ),
    );
  else {
    const left = pulseLeftWords(pulse);
    out.push(
      left
        ? step(
            'pulse_checks',
            'warning',
            'warning',
            `Pulse still has ${left} for this month. Fix them in Pulse, or tick this to close anyway. Closing here closes Pulse too.`,
            { fixHref: `${input.siblings.pulseUrl}/close`, fixLabel: 'Open Pulse close' },
            ticks,
          )
        : step(
            'pulse_checks',
            'warning',
            'done',
            'Pulse has nothing left to fix this month. Closing here closes Pulse too.',
          ),
    );
  }

  // accrual
  const accrual = input.accrual;
  out.push(
    accrual
      ? step(
          'accrual',
          'tick',
          'done',
          BigInt(accrual.totalCents) > BigInt(0)
            ? `Reviewed by ${accrual.name}: ${formatCents(accrual.totalCents)} of work done, not billed yet, is booked on ${formatIsoDate(end)} and reversed the next day.`
            : `Reviewed by ${accrual.name}: nothing to book this month.`,
        )
      : step(
          'accrual',
          'tick',
          'blocked',
          'Look at work done but not billed yet, then save the review (an amount of 0 is fine).',
          { fixHref: '#accrual', fixLabel: 'Review the accrual' },
        ),
  );

  // payroll_booked
  const payrollCount = payroll.rows[0]?.n ?? 0;
  out.push(
    payrollCount > 0
      ? step(
          'payroll_booked',
          'warning',
          'done',
          `${plural(payrollCount, 'payroll entry is', 'payroll entries are')} dated in the month.`,
        )
      : step(
          'payroll_booked',
          'warning',
          'warning',
          'No payroll entry is dated in the month. Post it on the Journal (lines on Payroll to pay), or tick that there was none.',
          { fixHref: '/journal/new', fixLabel: 'New entry' },
          ticks,
        ),
  );

  // sync_clear
  const s = sync.rows[0];
  const syncFix = {
    fixHref: `${routes.settings('accounting')}?month=${month}#totals`,
    fixLabel: 'Open Accounting tool',
  };
  if (!s?.connected) out.push(step('sync_clear', 'blocks', 'na', 'No accounting tool is connected.'));
  else if (s.before_start)
    out.push(
      step(
        'sync_clear',
        'blocks',
        'na',
        'This month is before the QuickBooks start date, so it is already there.',
      ),
    );
  else if (s.waiting + s.failed + s.conflicts > 0)
    out.push(
      step(
        'sync_clear',
        'blocks',
        'blocked',
        [
          s.waiting > 0 ? `${plural(s.waiting, 'record waits', 'records wait')} to go to QuickBooks` : null,
          s.failed > 0 ? `${plural(s.failed, 'record', 'records')} did not go through` : null,
          s.conflicts > 0
            ? `${plural(s.conflicts, 'record was', 'records were')} changed in QuickBooks`
            : null,
        ]
          .filter(Boolean)
          .join(', ')
          .concat(' for this month.')
          .replace(/^./, (c) => c.toUpperCase()),
        syncFix,
      ),
    );
  else if (s.parity === 'none')
    out.push(
      step(
        'sync_clear',
        'blocks',
        'blocked',
        'Everything is sent. Check the totals with QuickBooks for this month before you close.',
        { ...syncFix, fixLabel: 'Check the totals' },
      ),
    );
  else if (s.parity === 'stale')
    out.push(
      step(
        'sync_clear',
        'blocks',
        'blocked',
        'Something was sent after the last totals check. Check the totals with QuickBooks again.',
        { ...syncFix, fixLabel: 'Check the totals' },
      ),
    );
  else if (s.parity === 'fail')
    out.push(
      step(
        'sync_clear',
        'blocks',
        'blocked',
        `The totals differ from QuickBooks in ${plural(s.differences, 'account', 'accounts')}. Open the check to see which.`,
        { ...syncFix, fixLabel: 'See the differences' },
      ),
    );
  else
    out.push(
      step(
        'sync_clear',
        'blocks',
        'done',
        'Everything for the month is in QuickBooks, and the totals match to the cent.',
      ),
    );

  return out;
}, 1);
