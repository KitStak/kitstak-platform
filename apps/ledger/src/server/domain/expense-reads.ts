/**
 * Reads for expenses (docs/ledger/SPEC.md 6 `/expenses`, `/expenses/new`, `/expenses/[id]`,
 * `/expenses/pay`): the list with its tabs (Mine, Waiting for approval, To pay back, All, by right),
 * one expense with everything its page shows, what the form offers, what Pay people back needs, and
 * the counts for Home and the navigation.
 *
 * Who sees what is decided once, in expense-core.ts: everything with `ap:read`, their own plus the
 * ones sent to them for an approver, only their own for a submitter. An expense outside the reader's
 * reach reads as not there. Journal entries show only with `ap:read`. Cents leave as decimal strings.
 */
import 'server-only';
import { mileageSettings } from './expenses';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { forbidden } from '@/server/errors';
import {
  expenseApproveRefusal,
  expenseRuleWords,
  expenseSeparationApplies,
  OWN_EXPENSE_WORDS,
  receiptNeeded,
} from '@/lib/calc/expenses';
import type { ExpenseKind, ExpenseStatus } from '@/lib/ledger-enums';
import { listExpenseFiles, type AttachmentRow } from './attachments';
import { accountBalanceAsOf } from './bill-core';
import {
  expenseApproverCount,
  expenseApproverOptions,
  expenseReach,
  expenseSettings,
  reachWhere,
  type ExpenseReach,
} from './expense-core';
import { orgToday } from './invoices';
import { findRecord } from './records';
import { pulseJobLabels, pulseJobOptions, type PulseJobOption } from './pulse-jobs';
import { actorUserId, type DomainContext } from './_shared';
import { mayLedger } from './access';

export const EXPENSE_TABS = ['mine', 'waiting', 'to_pay_back', 'all'] as const;
export type ExpenseTab = (typeof EXPENSE_TABS)[number];

/** The tabs a reach shows, in order. */
export function tabsFor(reach: ExpenseReach): readonly ExpenseTab[] {
  if (reach === 'all') return EXPENSE_TABS;
  if (reach === 'queue') return ['mine', 'waiting'];
  return ['mine'];
}

export interface ExpenseListRow {
  readonly id: string;
  readonly number: string | null;
  readonly kind: ExpenseKind;
  readonly status: ExpenseStatus;
  readonly spentOn: string;
  readonly merchant: string | null;
  readonly amountCents: string;
  readonly personName: string | null;
  readonly isMine: boolean;
  readonly approverName: string | null;
  readonly waitingForMe: boolean;
  readonly category: string;
  readonly tag: string | null;
  readonly files: number;
  readonly needsReceipt: boolean;
}

function tabWhere(tab: ExpenseTab, me: string | null): SQL {
  switch (tab) {
    case 'mine':
      return me ? sql`x.submitted_by = ${me}::uuid` : sql`false`;
    case 'waiting':
      return sql`x.status = 'submitted'`;
    case 'to_pay_back':
      return sql`x.kind = 'reimbursement' and x.status = 'approved'`;
    case 'all':
      return sql`true`;
  }
}

type ListDbRow = {
  id: string;
  number: string | null;
  kind: ExpenseKind;
  status: ExpenseStatus;
  is_mileage: boolean;
  spent_on: string;
  merchant: string | null;
  amount: string;
  submitted_by: string | null;
  person_name: string | null;
  approver_id: string | null;
  approver_name: string | null;
  first_account: string | null;
  line_count: number;
  customer_name: string | null;
  files: number;
};

async function reachOrRefuse(ctx: DomainContext): Promise<ExpenseReach> {
  const { reach } = await expenseReach(ctx);
  if (!reach) throw forbidden("Your Ledger role doesn't include expenses.");
  return reach;
}

/** The expenses list for one tab, with the count of every tab the reader sees. */
export const listExpenses = scoped(async function listExpenses(
  ctx: DomainContext,
  filter: { readonly tab: ExpenseTab; readonly q?: string | null },
): Promise<{
  readonly rows: readonly ExpenseListRow[];
  readonly counts: Readonly<Record<ExpenseTab, number>>;
  readonly reach: ExpenseReach;
  readonly tabs: readonly ExpenseTab[];
}> {
  const reach = await reachOrRefuse(ctx);
  const tabs = tabsFor(reach);
  const tab = tabs.includes(filter.tab) ? filter.tab : 'mine';
  const me = actorUserId(ctx);
  const scope = reachWhere(reach, actorUserId(ctx));
  const settings = await expenseSettings(db, ctx);
  const q = filter.q?.trim().slice(0, 80) ?? '';
  const search = q
    ? sql`and (x.number ilike ${`%${q}%`} or x.merchant ilike ${`%${q}%`} or u.name ilike ${`%${q}%`})`
    : sql``;
  const order =
    tab === 'waiting'
      ? sql`(x.approver_id = ${me}::uuid) desc, x.submitted_at`
      : tab === 'to_pay_back'
        ? sql`u.name, x.spent_on`
        : sql`(x.status in ('draft', 'rejected')) desc, x.spent_on desc, x.number desc`;
  const [rows, counts] = await Promise.all([
    db.execute<ListDbRow>(
      sql`select x.id, x.number, x.kind, x.status, x.spent_on::text, x.merchant, x.amount_cents::text as amount, x.submitted_by, u.name as person_name, x.miles is not null as is_mileage,
                 x.approver_id, ua.name as approver_name,
                 (select a.name from ledger.expense_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
                   where l.org_id = x.org_id and l.expense_id = x.id order by l.position limit 1) as first_account,
                 (select count(*)::int from ledger.expense_lines l where l.org_id = x.org_id and l.expense_id = x.id) as line_count,
                 (select c.name from ledger.expense_lines l join core.customers c on c.id = l.customer_id
                   where l.org_id = x.org_id and l.expense_id = x.id and l.customer_id is not null order by l.position limit 1) as customer_name,
                 (select count(*)::int from ledger.attachments f where f.org_id = x.org_id and f.entity_type = 'expense' and f.entity_id = x.id) as files
            from ledger.expenses x left join core."user" u on u.id = x.submitted_by left join core."user" ua on ua.id = x.approver_id
           where x.org_id = ${ctx.orgId}::uuid and x.deleted_at is null and ${scope} and ${tabWhere(tab, me)} ${search}
           order by ${order} limit 300`,
    ),
    db.execute<Record<ExpenseTab, number>>(
      sql`select count(*) filter (where ${tabWhere('mine', me)})::int as mine, count(*) filter (where ${tabWhere('waiting', me)})::int as waiting,
                 count(*) filter (where ${tabWhere('to_pay_back', me)})::int as to_pay_back, count(*)::int as all
            from ledger.expenses x where x.org_id = ${ctx.orgId}::uuid and x.deleted_at is null and ${scope}`,
    ),
  ]);
  const counted = counts.rows[0] ?? { mine: 0, waiting: 0, to_pay_back: 0, all: 0 };
  return {
    reach,
    tabs,
    counts: counted,
    rows: rows.rows.map((row) => ({
      id: row.id,
      number: row.number,
      kind: row.kind,
      status: row.status,
      spentOn: row.spent_on,
      merchant: row.merchant,
      amountCents: row.amount,
      personName: row.person_name,
      isMine: row.submitted_by !== null && row.submitted_by === me,
      approverName: row.approver_name,
      waitingForMe: row.status === 'submitted' && row.approver_id !== null && row.approver_id === me,
      category: row.first_account
        ? row.line_count > 1
          ? `${row.first_account} and ${row.line_count - 1} more`
          : row.first_account
        : 'No category yet',
      tag: row.customer_name,
      files: row.files,
      needsReceipt:
        !row.is_mileage &&
        (row.status === 'draft' || row.status === 'rejected') &&
        row.files === 0 &&
        receiptNeeded(BigInt(row.amount), settings.receiptLimitCents),
    })),
  };
});

/* ------------------------------------------------------------------ one expense */

export interface ExpenseLineView {
  readonly id: string;
  readonly accountId: string;
  readonly accountLabel: string;
  readonly amountCents: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly pulseJobId: string | null;
  readonly jobLabel: string | null;
  readonly memo: string | null;
}

export interface ExpenseDetail {
  readonly id: string;
  readonly number: string | null;
  readonly kind: ExpenseKind;
  readonly status: ExpenseStatus;
  readonly spentOn: string;
  readonly merchant: string | null;
  readonly memo: string | null;
  readonly amountCents: string;
  readonly version: number;
  /** Miles driven for work, with the rate it was paid at and the trip. Null for a receipt expense. */
  readonly mileage: {
    readonly miles: string;
    readonly rate: string;
    readonly tripFrom: string | null;
    readonly tripTo: string | null;
  } | null;
  readonly paidFrom: { readonly id: string; readonly label: string } | null;
  readonly person: { readonly id: string | null; readonly name: string | null };
  readonly isMine: boolean;
  readonly lines: readonly ExpenseLineView[];
  readonly files: readonly AttachmentRow[];
  readonly receipt: { readonly needed: boolean; readonly limitCents: string };
  readonly approval: {
    readonly approverId: string | null;
    readonly approverName: string | null;
    readonly submittedAt: string | null;
    readonly approvedAt: string | null;
    readonly approvedByName: string | null;
    /** The reader is the one it was sent to. */
    readonly sentToMe: boolean;
    /** Why this reader may not approve it now, or null when they may. */
    readonly cannotApprove: string | null;
    readonly rejected: {
      readonly note: string;
      readonly byName: string | null;
      readonly at: string | null;
    } | null;
    readonly ruleWords: string;
  };
  readonly payment: {
    readonly id: string;
    readonly number: string | null;
    readonly paidOn: string;
    readonly accountName: string;
  } | null;
  readonly voided: { readonly at: string | null; readonly reason: string | null } | null;
  readonly reach: ExpenseReach;
  readonly timeline: readonly {
    readonly id: string;
    readonly verb: string;
    readonly who: string | null;
    readonly at: string;
    readonly note: string | null;
  }[];
  /** Journal entries, only for readers with `ap:read`. */
  readonly entries: readonly {
    readonly id: string;
    readonly number: string;
    readonly entryDate: string;
    readonly reverses: boolean;
  }[];
  readonly today: string;
}

const VERB_WORDS: Readonly<Record<string, string>> = {
  'expense.created': 'Entered',
  'expense.edited': 'Changed',
  'expense.submitted': 'Sent for approval',
  'expense.withdrawn': 'Taken back to change',
  'expense.approved': 'Approved',
  'expense.rejected': 'Sent back',
  'expense.voided': 'Voided',
  'expense.paid': 'Paid back',
  'expense.payment_voided': 'Payment voided, owed again',
  'expense.deleted': 'Deleted',
  'attachment.added': 'Receipt added',
  'attachment.removed': 'Receipt removed',
};

type DetailRow = {
  id: string;
  number: string | null;
  kind: ExpenseKind;
  status: ExpenseStatus;
  spent_on: string;
  merchant: string | null;
  memo: string | null;
  amount: string;
  version: number;
  miles: string | null;
  mile_rate: string | null;
  trip_from: string | null;
  trip_to: string | null;
  paid_from_account_id: string | null;
  paid_from_label: string | null;
  submitted_by: string | null;
  person_name: string | null;
  approver_id: string | null;
  approver_name: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  approved_by_name: string | null;
  rejected_note: string | null;
  rejected_by_name: string | null;
  rejected_at: string | null;
  reimbursement_payment_id: string | null;
  payment_number: string | null;
  payment_paid_on: string | null;
  payment_account: string | null;
  voided_at: string | null;
  void_reason: string | null;
};

/** One expense by number or id, with everything its page shows. Null when it is not there for this reader. */
export const getExpenseDetail = scoped(async function getExpenseDetail(
  ctx: DomainContext,
  ref: string,
): Promise<ExpenseDetail | null> {
  const { reach, access } = await expenseReach(ctx);
  if (!reach) return null;
  const found = await findRecord(ctx, 'expense', ref);
  if (!found) return null;
  const me = actorUserId(ctx);
  const result = await db.execute<DetailRow>(
    sql`select x.id, x.number, x.kind, x.status, x.spent_on::text, x.merchant, x.memo, x.amount_cents::text as amount, x.version,
               x.miles::text as miles, x.mile_rate::text as mile_rate, x.trip_from, x.trip_to,
               x.paid_from_account_id, pa.number || ' ' || pa.name as paid_from_label, x.submitted_by, u.name as person_name,
               x.approver_id, ua.name as approver_name, x.submitted_at::text, x.approved_at::text, ub.name as approved_by_name,
               x.rejected_note, ur.name as rejected_by_name, x.rejected_at::text, x.reimbursement_payment_id,
               rp.number as payment_number, rp.paid_on::text as payment_paid_on, ra.name as payment_account, x.voided_at::text, x.void_reason
          from ledger.expenses x
          left join ledger.accounts pa on pa.org_id = x.org_id and pa.id = x.paid_from_account_id
          left join core."user" u on u.id = x.submitted_by
          left join core."user" ua on ua.id = x.approver_id
          left join core."user" ub on ub.id = x.approved_by
          left join core."user" ur on ur.id = x.rejected_by
          left join ledger.reimbursement_payments rp on rp.org_id = x.org_id and rp.id = x.reimbursement_payment_id
          left join ledger.accounts ra on ra.org_id = rp.org_id and ra.id = rp.account_id
         where x.org_id = ${ctx.orgId}::uuid and x.id = ${found.id}::uuid and x.deleted_at is null and ${reachWhere(reach, actorUserId(ctx))}`,
  );
  const row = result.rows[0];
  if (!row) return null;
  const seesBooks = mayLedger(ctx, access, 'ap:read');
  const [lines, files, settings, count, today, timeline, entries] = await Promise.all([
    db.execute<{
      id: string;
      account_id: string;
      account_label: string;
      amount: string;
      customer_id: string | null;
      customer_name: string | null;
      pulse_job_id: string | null;
      memo: string | null;
    }>(
      sql`select l.id, l.account_id, a.number || ' ' || a.name as account_label, l.amount_cents::text as amount, l.customer_id, c.name as customer_name, l.pulse_job_id, l.memo
            from ledger.expense_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id left join core.customers c on c.id = l.customer_id
           where l.org_id = ${ctx.orgId}::uuid and l.expense_id = ${row.id}::uuid order by l.position`,
    ),
    listExpenseFiles(ctx, row.id),
    expenseSettings(db, ctx),
    expenseApproverCount(ctx),
    orgToday(ctx),
    db.execute<{
      id: string;
      verb: string;
      who: string | null;
      at: string;
      after: { note?: string; reason?: string; approver?: string; payment?: string } | null;
    }>(
      sql`select a.id, a.verb, u.name as who, a.created_at::text as at, a.after from ledger.activity a left join core."user" u on u.id = a.actor_id
           where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'expense' and a.entity_id = ${row.id}::uuid order by a.created_at desc limit 50`,
    ),
    seesBooks
      ? db.execute<{ id: string; number: string; entry_date: string; reverses: boolean }>(
          sql`select e.id, e.number, e.entry_date::text, e.reverses_entry_id is not null as reverses from ledger.journal_entries e
               where e.org_id = ${ctx.orgId}::uuid and e.source_type in ('expense', 'reimbursement') and e.source_id = ${row.id}::uuid order by e.created_at`,
        )
      : Promise.resolve({
          rows: [] as { id: string; number: string; entry_date: string; reverses: boolean }[],
        }),
  ]);
  const jobs = await pulseJobLabels(
    ctx,
    lines.rows.map((line) => line.pulse_job_id).filter((id): id is string => Boolean(id)),
  );
  const sentToMe = row.approver_id !== null && row.approver_id === me;
  const canApproveRight = mayLedger(ctx, access, 'expense:approve') && (reach === 'all' || sentToMe);
  let cannotApprove: string | null = null;
  if (row.status !== 'submitted') cannotApprove = 'It is not waiting for approval.';
  else if (!canApproveRight) cannotApprove = 'It was sent to someone else to approve.';
  else if (
    expenseApproveRefusal(
      { separateApproval: settings.separateApproval, approverCount: count, submittedBy: row.submitted_by },
      ctx.userId,
    )
  )
    cannotApprove = OWN_EXPENSE_WORDS;
  const amount = BigInt(row.amount);
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    status: row.status,
    spentOn: row.spent_on,
    merchant: row.merchant,
    memo: row.memo,
    amountCents: row.amount,
    version: row.version,
    mileage:
      row.miles && row.mile_rate
        ? {
            miles: row.miles.replace(/\.0$/, ''),
            rate: row.mile_rate,
            tripFrom: row.trip_from,
            tripTo: row.trip_to,
          }
        : null,
    paidFrom: row.paid_from_account_id
      ? { id: row.paid_from_account_id, label: row.paid_from_label ?? 'Company card' }
      : null,
    person: { id: row.submitted_by, name: row.person_name },
    isMine: row.submitted_by !== null && row.submitted_by === me,
    lines: lines.rows.map((line) => ({
      id: line.id,
      accountId: line.account_id,
      accountLabel: line.account_label,
      amountCents: line.amount,
      customerId: line.customer_id,
      customerName: line.customer_name,
      pulseJobId: line.pulse_job_id,
      jobLabel: line.pulse_job_id ? (jobs.get(line.pulse_job_id) ?? 'A Pulse job') : null,
      memo: line.memo,
    })),
    files,
    receipt: {
      needed: !row.miles && receiptNeeded(amount, settings.receiptLimitCents),
      limitCents: settings.receiptLimitCents.toString(),
    },
    approval: {
      approverId: row.approver_id,
      approverName: row.approver_name,
      submittedAt: row.submitted_at,
      approvedAt: row.approved_at,
      approvedByName: row.approved_by_name,
      sentToMe,
      cannotApprove,
      rejected:
        row.status === 'rejected' && row.rejected_note
          ? { note: row.rejected_note, byName: row.rejected_by_name, at: row.rejected_at }
          : null,
      ruleWords: expenseRuleWords({ separateApproval: settings.separateApproval, approverCount: count }),
    },
    payment:
      row.reimbursement_payment_id && row.payment_paid_on
        ? {
            id: row.reimbursement_payment_id,
            number: row.payment_number,
            paidOn: row.payment_paid_on,
            accountName: row.payment_account ?? 'the bank',
          }
        : null,
    voided: row.status === 'void' ? { at: row.voided_at, reason: row.void_reason } : null,
    reach,
    timeline: timeline.rows.map((item) => ({
      id: item.id,
      verb: VERB_WORDS[item.verb] ?? 'Changed',
      who: item.who,
      at: item.at,
      note:
        item.after?.note ??
        item.after?.reason ??
        (item.after?.approver
          ? `To ${item.after.approver}`
          : item.after?.payment
            ? `With ${item.after.payment}`
            : null),
    })),
    entries: entries.rows.map((entry) => ({
      id: entry.id,
      number: entry.number,
      entryDate: entry.entry_date,
      reverses: entry.reverses,
    })),
    today,
  };
});

/* ------------------------------------------------------------------ the expense form */

export interface ExpenseFormData {
  readonly today: string;
  readonly categories: readonly { readonly id: string; readonly label: string; readonly group: string }[];
  readonly cards: readonly { readonly id: string; readonly label: string; readonly kind: 'card' | 'bank' }[];
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  readonly jobs: readonly PulseJobOption[];
  readonly pulseConnected: boolean;
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  readonly defaultApproverId: string | null;
  readonly receiptLimitCents: string;
  readonly ruleWords: string;
  /** The shop's rate per mile ("0.7000") and whether mileage has an account to go to. */
  readonly mileageRate: string;
  readonly mileageReady: boolean;
}

const GROUP_WORDS: Readonly<Record<string, string>> = {
  cost_of_service: 'Cost of service',
  expense: 'Expenses',
  fixed: 'Things you own',
  other_current: 'Things you own',
  other: 'Other',
};

/** Everything the expense form offers: categories, cards, clients, Pulse jobs and approvers. */
export const expenseFormData = scoped(async function expenseFormData(
  ctx: DomainContext,
): Promise<ExpenseFormData> {
  const { access } = await expenseReach(ctx);
  if (!mayLedger(ctx, access, 'expense:submit')) throw forbidden("Your Ledger role doesn't add expenses.");
  const me = actorUserId(ctx);
  const [today, categories, cards, customers, jobs, approvers, settings, count, last, mileage] =
    await Promise.all([
      orgToday(ctx),
      db.execute<{ id: string; label: string; subtype: string }>(
        sql`select id, name as label, subtype from ledger.accounts
           where org_id = ${ctx.orgId}::uuid and archived_at is null and type in ('expense', 'asset')
             and subtype not in ('bank', 'card', 'undeposited', 'receivable', 'payable', 'unbilled', 'sales_tax') and system_key is null
             and coalesce(pulse_cost_category, '') <> 'salaried_staff' and name !~* '(wage|salar|payroll|benefit|agency labor)'
           order by number`,
      ),
      db.execute<{ id: string; label: string; subtype: 'card' | 'bank' }>(
        sql`select id, name as label, subtype from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null and subtype in ('card', 'bank') order by subtype desc, number`,
      ),
      db.execute<{ id: string; name: string }>(
        sql`select id, name from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null order by lower(name)`,
      ),
      pulseJobOptions(ctx),
      expenseApproverOptions(ctx),
      expenseSettings(db, ctx),
      expenseApproverCount(ctx),
      me
        ? db.execute<{ approver_id: string }>(
            sql`select approver_id from ledger.expenses where org_id = ${ctx.orgId}::uuid and submitted_by = ${me}::uuid and approver_id is not null and approver_id <> ${me}::uuid order by submitted_at desc nulls last limit 1`,
          )
        : Promise.resolve({ rows: [] as { approver_id: string }[] }),
      mileageSettings(db, ctx),
    ]);
  const separate = expenseSeparationApplies({
    separateApproval: settings.separateApproval,
    approverCount: count,
  });
  const offered = separate ? approvers.filter((row) => row.userId !== me) : approvers;
  const lastId = last.rows[0]?.approver_id ?? null;
  const defaultApproverId =
    lastId && offered.some((row) => row.userId === lastId)
      ? lastId
      : offered.length === 1
        ? offered[0]!.userId
        : null;
  return {
    today,
    categories: categories.rows.map((row) => ({
      id: row.id,
      label: row.label,
      group: GROUP_WORDS[row.subtype] ?? 'Other',
    })),
    cards: cards.rows.map((row) => ({ id: row.id, label: row.label, kind: row.subtype })),
    customers: customers.rows,
    jobs,
    pulseConnected: jobs.length > 0,
    approvers: offered,
    defaultApproverId,
    receiptLimitCents: settings.receiptLimitCents.toString(),
    ruleWords: expenseRuleWords({ separateApproval: settings.separateApproval, approverCount: count }),
    mileageRate: mileage.rate,
    mileageReady: mileage.accountId !== null,
  };
});

/** The people this person may send an expense to: everyone who can approve expenses, less themselves when nobody approves their own. */
export const offeredApprovers = scoped(async function offeredApprovers(
  ctx: DomainContext,
): Promise<readonly { readonly userId: string; readonly name: string }[]> {
  const [approvers, settings, count] = await Promise.all([
    expenseApproverOptions(ctx),
    expenseSettings(db, ctx),
    expenseApproverCount(ctx),
  ]);
  const me = actorUserId(ctx);
  return expenseSeparationApplies({ separateApproval: settings.separateApproval, approverCount: count })
    ? approvers.filter((row) => row.userId !== me)
    : approvers;
});

/* ------------------------------------------------------------------ paying people back */

export interface PayBackData {
  readonly today: string;
  readonly expenses: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly personId: string | null;
    readonly personName: string | null;
    readonly spentOn: string;
    readonly merchant: string | null;
    readonly category: string;
    readonly amountCents: string;
  }[];
  readonly accounts: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: 'bank' | 'card';
    readonly balanceCents: string;
  }[];
  readonly owedToPeopleCents: string;
  readonly payments: readonly {
    readonly id: string;
    readonly number: string | null;
    readonly paidOn: string;
    readonly accountName: string;
    readonly amountCents: string;
    readonly count: number;
    readonly people: string;
    readonly voided: boolean;
    readonly voidReason: string | null;
  }[];
}

/** What Pay people back shows: approved reimbursements by person, accounts to pay from, past payments. */
export const payBackData = scoped(async function payBackData(ctx: DomainContext): Promise<PayBackData> {
  const { access } = await expenseReach(ctx);
  if (!mayLedger(ctx, access, 'bill:pay')) throw forbidden("Your Ledger role doesn't pay people back.");
  const today = await orgToday(ctx);
  const [expenses, accounts, owed, payments] = await Promise.all([
    db.execute<{
      id: string;
      number: string | null;
      submitted_by: string | null;
      person_name: string | null;
      spent_on: string;
      merchant: string | null;
      category: string | null;
      amount: string;
    }>(
      sql`select x.id, x.number, x.submitted_by, u.name as person_name, x.spent_on::text, x.merchant, x.amount_cents::text as amount,
                 (select a.name from ledger.expense_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id where l.org_id = x.org_id and l.expense_id = x.id order by l.position limit 1) as category
            from ledger.expenses x left join core."user" u on u.id = x.submitted_by
           where x.org_id = ${ctx.orgId}::uuid and x.deleted_at is null and x.kind = 'reimbursement' and x.status = 'approved'
           order by u.name, x.spent_on, x.number`,
    ),
    db.execute<{ id: string; label: string; subtype: 'bank' | 'card' }>(
      sql`select id, number || ' ' || name as label, subtype from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null and subtype in ('bank', 'card') order by subtype, number`,
    ),
    db.execute<{ net: string }>(
      sql`select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
           where l.org_id = ${ctx.orgId}::uuid and a.system_key = 'reimbursements'`,
    ),
    db.execute<{
      id: string;
      number: string | null;
      paid_on: string;
      account_name: string | null;
      amount: string;
      count: number;
      people: string | null;
      voided: boolean;
      void_reason: string | null;
    }>(
      sql`select r.id, r.number, r.paid_on::text, a.name as account_name, r.amount_cents::text as amount, r.voided_at is not null as voided, r.void_reason,
                 (select count(*)::int from ledger.activity v where v.org_id = r.org_id and v.entity_type = 'expense' and v.verb = 'expense.paid' and v.after ->> 'payment' = r.number) as count,
                 (select string_agg(distinct u.name, ', ') from ledger.activity v join ledger.expenses x on x.org_id = v.org_id and x.id = v.entity_id left join core."user" u on u.id = x.submitted_by
                   where v.org_id = r.org_id and v.entity_type = 'expense' and v.verb = 'expense.paid' and v.after ->> 'payment' = r.number) as people
            from ledger.reimbursement_payments r left join ledger.accounts a on a.org_id = r.org_id and a.id = r.account_id
           where r.org_id = ${ctx.orgId}::uuid order by r.paid_on desc, r.number desc limit 50`,
    ),
  ]);
  const balances = await Promise.all(accounts.rows.map((row) => accountBalanceAsOf(db, ctx, row.id, today)));
  return {
    today,
    expenses: expenses.rows.map((row) => ({
      id: row.id,
      number: row.number,
      personId: row.submitted_by,
      personName: row.person_name,
      spentOn: row.spent_on,
      merchant: row.merchant,
      category: row.category ?? 'Expense',
      amountCents: row.amount,
    })),
    accounts: accounts.rows.map((row, index) => ({
      id: row.id,
      label: row.label,
      kind: row.subtype,
      balanceCents: (balances[index] ?? BigInt(0)).toString(),
    })),
    owedToPeopleCents: owed.rows[0]?.net ?? '0',
    payments: payments.rows.map((row) => ({
      id: row.id,
      number: row.number,
      paidOn: row.paid_on,
      accountName: row.account_name ?? 'Bank',
      amountCents: row.amount,
      count: row.count,
      people: row.people ?? '',
      voided: row.voided,
      voidReason: row.void_reason,
    })),
  };
});

/* ------------------------------------------------------------------ Home and the navigation */

export interface ExpensesHome {
  readonly waitingForMe: number;
  readonly sentBackToMe: number;
  readonly myDrafts: number;
  /** Only for readers who pay people back (`bill:pay`); null otherwise. */
  readonly toPayBackCount: number | null;
  readonly toPayBackCents: string | null;
}

/** The expense facts Home and the Expenses page summary show. Amounts only for readers who pay people back. */
export const expensesHome = scoped(async function expensesHome(
  ctx: DomainContext,
): Promise<ExpensesHome | null> {
  const { reach, access } = await expenseReach(ctx);
  if (!reach) return null;
  const me = actorUserId(ctx);
  if (!me) return null;
  const pays = mayLedger(ctx, access, 'bill:pay');
  const result = await db.execute<{
    waiting: number;
    sent_back: number;
    drafts: number;
    to_pay: number;
    to_pay_cents: string;
  }>(
    sql`select count(*) filter (where x.status = 'submitted' and x.approver_id = ${me}::uuid)::int as waiting,
               count(*) filter (where x.status = 'rejected' and x.submitted_by = ${me}::uuid)::int as sent_back,
               count(*) filter (where x.status = 'draft' and x.submitted_by = ${me}::uuid)::int as drafts,
               count(*) filter (where x.kind = 'reimbursement' and x.status = 'approved')::int as to_pay,
               coalesce(sum(x.amount_cents) filter (where x.kind = 'reimbursement' and x.status = 'approved'), 0)::text as to_pay_cents
          from ledger.expenses x where x.org_id = ${ctx.orgId}::uuid and x.deleted_at is null`,
  );
  const row = result.rows[0];
  return {
    waitingForMe: mayLedger(ctx, access, 'expense:approve') ? (row?.waiting ?? 0) : 0,
    sentBackToMe: row?.sent_back ?? 0,
    myDrafts: row?.drafts ?? 0,
    toPayBackCount: pays ? (row?.to_pay ?? 0) : null,
    toPayBackCents: pays ? (row?.to_pay_cents ?? '0') : null,
  };
});

/** The Expenses badge: expenses waiting for this person's approval. Null when they cannot approve. */
export const expensesWaitingCount = scoped(async function expensesWaitingCount(
  ctx: DomainContext,
  canApprove: boolean,
): Promise<number | null> {
  if (!canApprove) return null;
  const me = actorUserId(ctx);
  if (!me) return 0;
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ledger.expenses where org_id = ${ctx.orgId}::uuid and deleted_at is null and status = 'submitted' and approver_id = ${me}::uuid`,
  );
  return result.rows[0]?.n ?? 0;
});
