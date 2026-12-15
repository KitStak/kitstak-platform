/**
 * Reads for bills (docs/ledger/SPEC.md 6 `/bills`, `/bills/new`, `/bills/[ref]`): the list with its
 * tabs and counts, one bill with everything its page shows, and what the bill form offers.
 *
 * Money hiding (3.3): with `ap:read` a reader sees every bill. An approver (only `ap:queue`) sees the
 * bills sent to them and nothing else of payables: no payments, no vendor balances, and never an
 * invoice field (a DTO test walks the approver's answer). Cents leave as decimal strings.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { forbidden } from '@/server/errors';
import { approvalRuleWords, approveRefusal, payRefusal, refusalWords, type BillKind } from '@/lib/calc/bills';
import {
  agencyCheck,
  agencyCheckWords,
  receiptLineWords,
  type ReceiptCheck,
  type ReceiptLineCheck,
} from '@/lib/calc/bill-checks';
import { COMPANY_COST_CATEGORIES } from '@kitstak/ledger-bridge';
import { OVERHEAD_CATEGORY_WORDS, pulseRepeatFlag, type PulseRepeatFlag } from '@/lib/calc/overhead';
import { daysBetween, formatIsoDate, monthOf, weekdayOf } from '@/lib/dates';
import { monthLabel } from '@/features/close/months';
import type { BillStatus, TermsKind } from '@/lib/ledger-enums';
import { orgSiblingLevel } from '@/server/entitlements';
import { ledgerAccessFor } from './access';
import { listBillFiles, type AttachmentRow } from './attachments';
import { approverCount, approverOptions, billSettings } from './bill-core';
import { crewAvailability, readAgencyHours } from './crew-hours';
import { orgToday } from './invoices';
import { pulseRepeatMonths } from './pulse-jobs';
import { findRecord } from './records';
import { wmsPurchaseSchema } from './wms-purchase-orders';
import { actorUserId, isUuid, type DomainContext } from './_shared';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export const BILL_TABS = ['waiting', 'to_pay', 'drafts', 'paid', 'credits', 'all'] as const;
export type BillTab = (typeof BILL_TABS)[number];

export interface BillListRow {
  readonly id: string;
  readonly kind: BillKind;
  readonly number: string | null;
  readonly status: BillStatus;
  readonly vendorId: string;
  readonly vendorName: string;
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly payOn: string | null;
  readonly daysPastDue: number | null;
  readonly totalCents: string;
  readonly balanceCents: string;
  readonly paidCents: string;
  readonly approverName: string | null;
  readonly waiting: boolean;
  readonly waitingForMe: boolean;
  readonly sentBack: boolean;
  readonly receiptFlag: boolean;
  readonly agencyFlag: boolean;
  readonly files: number;
}

const TAB_WHERE: Readonly<Record<BillTab, SQL>> = {
  waiting: sql`b.status = 'draft' and b.approval_requested_at is not null`,
  to_pay: sql`b.kind = 'bill' and b.status in ('approved', 'scheduled')`,
  drafts: sql`b.status = 'draft' and b.approval_requested_at is null`,
  paid: sql`b.kind = 'bill' and b.status = 'paid'`,
  credits: sql`b.kind = 'vendor_credit' and b.status <> 'draft'`,
  all: sql`true`,
};

const TAB_ORDER: Readonly<Record<BillTab, SQL>> = {
  waiting: sql`b.approval_requested_at`,
  to_pay: sql`coalesce(b.pay_on, b.due_date, b.bill_date), b.number`,
  drafts: sql`b.updated_at desc`,
  paid: sql`b.bill_date desc, b.number desc`,
  credits: sql`b.bill_date desc`,
  all: sql`b.bill_date desc, b.number desc`,
};

/** Whose bills the reader may see: all with `ap:read`, else only the ones sent to them. */
async function scopeFor(ctx: DomainContext): Promise<{ readonly all: boolean; readonly where: SQL }> {
  const access = await ledgerAccessFor(ctx);
  if (access.rights.includes('ap:read')) return { all: true, where: sql`true` };
  if (access.rights.includes('ap:queue'))
    return { all: false, where: sql`b.approver_id = ${ctx.userId}::uuid` };
  throw forbidden("Your Ledger role doesn't include bills.");
}

type ListDbRow = {
  id: string;
  kind: BillKind;
  number: string | null;
  status: BillStatus;
  vendor_id: string;
  vendor_name: string;
  vendor_ref: string | null;
  bill_date: string;
  due_date: string | null;
  pay_on: string | null;
  total: string;
  balance: string;
  paid: string;
  approver_id: string | null;
  approver_name: string | null;
  requested: boolean;
  sent_back: boolean;
  receipt_flag: boolean | null;
  agency_flag: boolean | null;
  files: number;
};

export const listBills = scoped(async function listBills(
  ctx: DomainContext,
  filter: {
    readonly tab: BillTab;
    readonly q?: string | null;
    readonly vendorId?: string | null;
    review?: { week: string } | { poLines: readonly string[] };
  },
): Promise<{
  readonly rows: readonly BillListRow[];
  readonly counts: Readonly<Record<BillTab, number>>;
  readonly seesAll: boolean;
  readonly today: string;
}> {
  const scope = await scopeFor(ctx);
  const review = filter.review;
  const match = !review
    ? sql``
    : 'week' in review
      ? sql`and b.kind='bill' and 'temp_agency'=any(v.kinds) and b.agency_week_start between ${review.week}::date and ${review.week}::date+6`
      : review.poLines.length
        ? sql`and b.kind='bill' and exists(select from ledger.bill_lines l where l.org_id=b.org_id and l.bill_id=b.id and l.wms_po_line_id in (${sql.join(
            review.poLines.map((id) => sql`${id}`),
            sql`,`,
          )}))`
        : sql`and false`;
  const today = await orgToday(ctx);
  const q = filter.q?.trim().slice(0, 80) ?? '';
  const search = q
    ? sql`and (b.number ilike ${`%${q}%`} or v.name ilike ${`%${q}%`} or b.vendor_ref ilike ${`%${q}%`})`
    : sql``;
  const vendor =
    filter.vendorId && isUuid(filter.vendorId) ? sql`and b.vendor_id = ${filter.vendorId}::uuid` : sql``;
  const order =
    filter.tab === 'waiting'
      ? sql`(b.approver_id = ${ctx.userId}::uuid) desc, b.approval_requested_at`
      : TAB_ORDER[filter.tab];
  const [rows, counts] = await Promise.all([
    db.execute<ListDbRow>(
      sql`select b.id, b.kind, b.number, b.status, b.vendor_id, v.name as vendor_name, b.vendor_ref, b.bill_date::text, b.due_date::text, b.pay_on::text,
                 b.total_cents::text as total, b.balance_cents::text as balance, b.paid_cents::text as paid, b.approver_id, u.name as approver_name,
                 b.approval_requested_at is not null as requested, b.sent_back_note is not null as sent_back,
                 (b.checks -> 'receipt' ->> 'flagged')::boolean as receipt_flag, (b.checks -> 'agency' ->> 'flagged')::boolean as agency_flag,
                 (select count(*)::int from ledger.attachments a where a.org_id = b.org_id and a.entity_type = 'bill' and a.entity_id = b.id) as files
            from ledger.bills b join core.vendors v on v.id = b.vendor_id left join core."user" u on u.id = b.approver_id
           where b.org_id = ${ctx.orgId}::uuid and b.deleted_at is null and ${scope.where} and ${TAB_WHERE[filter.tab]} ${search} ${vendor} ${match}
           order by ${order} limit 300`,
    ),
    db.execute<Record<BillTab, number>>(
      sql`select count(*) filter (where ${TAB_WHERE.waiting})::int as waiting, count(*) filter (where ${TAB_WHERE.to_pay})::int as to_pay,
                 count(*) filter (where ${TAB_WHERE.drafts})::int as drafts, count(*) filter (where ${TAB_WHERE.paid})::int as paid,
                 count(*) filter (where ${TAB_WHERE.credits})::int as credits, count(*)::int as all
            from ledger.bills b where b.org_id = ${ctx.orgId}::uuid and b.deleted_at is null and ${scope.where}`,
    ),
  ]);
  const me = actorUserId(ctx);
  return {
    rows: rows.rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      number: row.number,
      status: row.status,
      vendorId: row.vendor_id,
      vendorName: row.vendor_name,
      vendorRef: row.vendor_ref,
      billDate: row.bill_date,
      dueDate: row.due_date,
      payOn: row.pay_on,
      daysPastDue:
        row.kind === 'bill' && ['approved', 'scheduled'].includes(row.status) && row.due_date
          ? daysBetween(row.due_date, today)
          : null,
      totalCents: row.total,
      balanceCents: row.balance,
      paidCents: row.paid,
      approverName: row.approver_name,
      waiting: row.status === 'draft' && row.requested,
      waitingForMe: row.status === 'draft' && row.requested && row.approver_id === me,
      sentBack: row.status === 'draft' && row.sent_back,
      receiptFlag: row.receipt_flag === true,
      agencyFlag: row.agency_flag === true,
      files: row.files,
    })),
    counts: counts.rows[0]!,
    seesAll: scope.all,
    today,
  };
});

/* ------------------------------------------------------------------ one bill */

export interface BillLineView {
  readonly id: string;
  readonly description: string;
  readonly accountId: string;
  readonly accountLabel: string;
  readonly quantity: string | null;
  readonly unitPrice: string | null;
  readonly unitLabel: string | null;
  readonly amountCents: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly wmsPoLineId: string | null;
  readonly wmsPoCode: string | null;
  readonly receipt: { readonly words: string; readonly flagged: boolean } | null;
}

/**
 * The agency hours row. Without Crew there is no comparison (`crewConnected: false`); with Crew the
 * billed hours are set against the hours Crew approved for that agency and week.
 */
export type BillAgencyRow =
  | { readonly crewConnected: false }
  | {
      readonly crewConnected: true;
      readonly headline: string | null;
      readonly detail: string;
      readonly flagged: boolean;
    };

/** The agency row of one bill: reads Crew only for a temp agency bill. Never throws. */
export const agencyRowFor = scoped(async function agencyRowFor(
  ctx: DomainContext,
  bill: {
    readonly isAgency: boolean;
    readonly kind: BillKind;
    readonly vendorId: string;
    readonly billedHours: string | null;
    readonly weekStart: string | null;
  },
  toleranceHours: string,
): Promise<BillAgencyRow | null> {
  if (!bill.isAgency || bill.kind !== 'bill') return null;
  // A read: a view only Crew still checks the bill against the hours it approved (CR-4).
  if (!(await crewAvailability(ctx, 'read')).available) return { crewConnected: false };
  if (!bill.billedHours || !bill.weekStart) {
    return {
      crewConnected: true,
      headline: null,
      detail: 'Add the billed hours and the week to this bill, and Ledger checks them against Crew.',
      flagged: false,
    };
  }
  const crew = await readAgencyHours(ctx, { vendorId: bill.vendorId, weekStart: bill.weekStart });
  if (!crew.available) return { crewConnected: false };
  const words = agencyCheckWords(
    agencyCheck({ billedHours: bill.billedHours, crewHours: crew.hours, rateCents: null, toleranceHours }),
    toleranceHours,
    crew.weeksWaiting,
  );
  const crewWeek =
    crew.crewWeekStart !== bill.weekStart
      ? ` Crew weeks start on ${WEEKDAYS[weekdayOf(crew.crewWeekStart)]}, so this uses the Crew week of ${formatIsoDate(crew.crewWeekStart)}.`
      : '';
  return { crewConnected: true, ...words, detail: `${words.detail}${crewWeek}` };
});

export interface BillDetail {
  readonly id: string;
  readonly kind: BillKind;
  readonly number: string | null;
  readonly status: BillStatus;
  readonly vendor: { readonly id: string; readonly name: string; readonly isAgency: boolean };
  readonly vendorRef: string | null;
  readonly billDate: string;
  readonly dueDate: string | null;
  readonly termsId: string | null;
  readonly termsName: string | null;
  readonly payOn: string | null;
  readonly daysPastDue: number | null;
  readonly memo: string | null;
  readonly totalCents: string;
  readonly paidCents: string;
  readonly creditedCents: string;
  readonly balanceCents: string;
  readonly agencyWeekStart: string | null;
  readonly billedHours: string | null;
  readonly version: number;
  readonly lines: readonly BillLineView[];
  readonly files: readonly AttachmentRow[];
  readonly receipt: {
    readonly flagged: boolean;
    readonly checkedAt: string | null;
    readonly toleranceBp: number;
  } | null;
  readonly wmsConnected: boolean;
  /**
   * A recurring bill for a month Pulse's own repeating costs also counted (F-130): the words the page
   * shows, so a person decides which one counts. Null otherwise.
   */
  readonly pulseRepeat: { readonly month: string; readonly words: string } | null;
  /** The temp agency hours row (4.7.3). Null when the bill is not a temp agency bill. */
  readonly agency: BillAgencyRow | null;
  readonly approval: {
    readonly approverId: string | null;
    readonly approverName: string | null;
    readonly requestedAt: string | null;
    readonly approvedAt: string | null;
    readonly approvedByName: string | null;
    readonly autoApproved: boolean;
    readonly enteredByName: string | null;
    readonly sentBack: {
      readonly note: string;
      readonly byName: string | null;
      readonly at: string | null;
    } | null;
    /** Null when this reader may approve it now; else the plain reason. */
    readonly cannotApprove: string | null;
    readonly cannotPay: string | null;
    readonly ruleWords: string;
    readonly isMine: boolean;
  };
  readonly voided: { readonly at: string | null; readonly reason: string | null } | null;
  /** Only with `ap:read`. */
  readonly payments: readonly {
    readonly applicationId: string;
    readonly kind: 'payment' | 'credit';
    readonly id: string;
    readonly number: string | null;
    readonly date: string;
    readonly amountCents: string;
    readonly removed: boolean;
  }[];
  readonly entries: readonly {
    readonly id: string;
    readonly number: string;
    readonly entryDate: string;
    readonly reverses: boolean;
  }[];
  readonly timeline: readonly {
    readonly id: string;
    readonly verb: string;
    readonly who: string | null;
    readonly at: string;
    readonly note: string | null;
  }[];
  readonly today: string;
  readonly seesAll: boolean;
}

type DetailRow = {
  id: string;
  kind: BillKind;
  number: string | null;
  status: BillStatus;
  vendor_id: string;
  vendor_name: string;
  vendor_kinds: string[] | null;
  vendor_ref: string | null;
  bill_date: string;
  due_date: string | null;
  terms_id: string | null;
  terms_name: string | null;
  pay_on: string | null;
  memo: string | null;
  total: string;
  paid: string;
  credited: string;
  balance: string;
  agency_week_start: string | null;
  billed_hours: string | null;
  version: number;
  checks: {
    receipt?: ReceiptCheck & { checkedAt?: string; toleranceBp?: number };
    pulseRepeat?: PulseRepeatFlag & { checkedAt?: string };
  } | null;
  source: string;
  is_sample: boolean;
  approver_id: string | null;
  approver_name: string | null;
  approval_requested_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  auto_approved: boolean;
  created_by: string | null;
  entered_by_name: string | null;
  sent_back_note: string | null;
  sent_back_by_name: string | null;
  sent_back_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
};

const VERB_WORDS: Readonly<Record<string, string>> = {
  'bill.created': 'Entered',
  'vendor_credit.created': 'Entered',
  'bill.edited': 'Changed',
  'bill.approval_requested': 'Sent for approval',
  'bill.approved': 'Approved',
  'vendor_credit.approved': 'Approved',
  'bill.auto_approved': 'Approved on entry by the auto approve rule',
  'bill.sent_back': 'Sent back',
  'bill.voided': 'Voided',
  'bill.scheduled': 'Pay date set',
  'bill.unscheduled': 'Pay date cleared',
  'bill.paid': 'Payment recorded',
  'bill.credited': 'Vendor credit applied',
  'vendor_credit.applied': 'Applied to a bill',
  'vendor_credit.removed': 'Taken off a bill',
  'attachment.added': 'File added',
  'attachment.removed': 'File removed',
};

const COMPANY = new Set<string>(COMPANY_COST_CATEGORIES);

/** "rent", "rent and utilities", "rent, utilities and insurance". */
function categoryWords(categories: readonly string[]): string {
  const words = categories.map((category) => (OVERHEAD_CATEGORY_WORDS[category] ?? category).toLowerCase());
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** What the page says about a recurring bill whose month Pulse's own repeating costs also counted (F-130). */
export function pulseRepeatWords(flag: PulseRepeatFlag, draft: boolean): string {
  const what = `${categoryWords(flag.categories)} for ${monthLabel(flag.month)}`;
  return draft
    ? `Pulse already counted ${what} with its own repeating cost. If you approve this bill, that month counts twice in Pulse unless you delete Pulse's cost on its Overhead page. If Pulse's cost is the right one, delete this draft instead.`
    : `Pulse also counted ${what} with its own repeating cost, so that month counts twice in Pulse. Delete Pulse's cost on its Overhead page.`;
}

/**
 * The F-130 flag of a recurring bill: read live from Pulse, so it goes away once Pulse's cost is
 * deleted and shows for a draft made just before Pulse counted the month. When Pulse cannot be read
 * (locked, or a failed read) the flag stored when the draft was made stands.
 */
async function pulseRepeatOf(
  ctx: DomainContext,
  row: Pick<DetailRow, 'kind' | 'source' | 'is_sample' | 'status' | 'bill_date' | 'checks'>,
  lineCategories: readonly (string | null)[],
): Promise<{ readonly month: string; readonly words: string } | null> {
  if (row.kind !== 'bill' || row.source !== 'recurring' || row.is_sample || row.status === 'void')
    return null;
  const month = monthOf(row.bill_date);
  const categories = lineCategories.filter((category): category is string =>
    category === null ? false : COMPANY.has(category),
  );
  // No line reaches Pulse as a company cost (any more): nothing can count twice.
  if (categories.length === 0) return null;
  const live = await pulseRepeatMonths(ctx, month, month);
  const flag = live ? pulseRepeatFlag(month, categories, live) : (row.checks?.pulseRepeat ?? null);
  return flag ? { month: flag.month, words: pulseRepeatWords(flag, row.status === 'draft') } : null;
}

/** One bill by number or id, with everything its page shows. Null when it is not there for this reader. */
export const getBillDetail = scoped(async function getBillDetail(
  ctx: DomainContext,
  ref: string,
): Promise<BillDetail | null> {
  const found = await findRecord(ctx, 'bill', ref);
  if (!found) return null;
  const scope = await scopeFor(ctx);
  const today = await orgToday(ctx);
  const result = await db.execute<DetailRow>(
    sql`select b.id, b.kind, b.number, b.status, b.vendor_id, v.name as vendor_name, v.kinds as vendor_kinds, b.vendor_ref, b.bill_date::text, b.due_date::text,
               b.terms_id, t.name as terms_name, b.pay_on::text, b.memo, b.total_cents::text as total, b.paid_cents::text as paid, b.credited_cents::text as credited,
               b.balance_cents::text as balance, b.agency_week_start::text, b.billed_hours::text, b.version, b.checks, b.source, b.is_sample,
               b.approver_id, ua.name as approver_name, b.approval_requested_at::text, b.approved_at::text, b.approved_by, ub.name as approved_by_name, b.auto_approved,
               b.created_by, uc.name as entered_by_name, b.sent_back_note, us.name as sent_back_by_name, b.sent_back_at::text, b.voided_at::text, b.void_reason
          from ledger.bills b join core.vendors v on v.id = b.vendor_id
          left join ledger.terms t on t.org_id = b.org_id and t.id = b.terms_id
          left join core."user" ua on ua.id = b.approver_id left join core."user" ub on ub.id = b.approved_by
          left join core."user" uc on uc.id = b.created_by left join core."user" us on us.id = b.sent_back_by
         where b.org_id = ${ctx.orgId}::uuid and b.id = ${found.id}::uuid and ${scope.where}`,
  );
  const row = result.rows[0];
  if (!row) return null;
  const [lineRows, files, settings, approvers, wms, access] = await Promise.all([
    db.execute<{
      id: string;
      description: string;
      account_id: string;
      account_label: string;
      quantity: string | null;
      unit_price: string | null;
      unit_label: string | null;
      amount: string;
      customer_id: string | null;
      customer_name: string | null;
      wms_po_line_id: string | null;
      wms_po_code: string | null;
      category: string | null;
    }>(
      sql`select l.id, l.description, l.account_id, a.number || ' ' || a.name as account_label, l.quantity::text, l.unit_price::text, l.unit_label, l.amount_cents::text as amount,
                 l.customer_id, c.name as customer_name, l.wms_po_line_id, l.wms_po_code, a.pulse_cost_category as category
            from ledger.bill_lines l join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id left join core.customers c on c.id = l.customer_id
           where l.org_id = ${ctx.orgId}::uuid and l.bill_id = ${row.id}::uuid order by l.position`,
    ),
    listBillFiles(ctx, row.id),
    billSettings(db, ctx),
    approverCount(ctx),
    wmsPurchaseSchema(ctx, 'read'),
    ledgerAccessFor(ctx),
  ]);
  const receiptLines = new Map<string, ReceiptLineCheck>(
    (row.checks?.receipt?.lines ?? []).map((line) => [line.lineId, line]),
  );
  const agency = await agencyRowFor(
    ctx,
    {
      isAgency: (row.vendor_kinds ?? []).includes('temp_agency'),
      kind: row.kind,
      vendorId: row.vendor_id,
      billedHours: row.billed_hours,
      weekStart: row.agency_week_start,
    },
    settings.agencyHoursTolerance,
  );
  const facts = {
    separateApproval: settings.separateApproval,
    approverCount: approvers,
    enteredBy: row.created_by,
    approvedBy: row.approved_by,
  };
  const me = actorUserId(ctx) ?? '';
  const approveBlock = !access.rights.includes('bill:approve')
    ? "Your Ledger role doesn't approve bills."
    : !scope.all && row.approver_id !== me
      ? 'This bill is not in your queue.'
      : (() => {
          const refusal = approveRefusal(facts, me);
          return refusal ? refusalWords(refusal) : null;
        })();
  const payBlock = !access.rights.includes('bill:pay')
    ? "Your Ledger role doesn't record payments."
    : (() => {
        const refusal = payRefusal(facts, me);
        return refusal ? refusalWords(refusal) : null;
      })();
  const [payments, entries, timeline] = await Promise.all([
    scope.all
      ? db.execute<{
          application_id: string;
          kind: 'payment' | 'credit';
          id: string;
          number: string | null;
          date: string;
          amount: string;
          removed: boolean;
        }>(
          sql`select a.id as application_id, case when a.bill_payment_id is not null then 'payment' else 'credit' end as kind,
                     coalesce(a.bill_payment_id, case when a.bill_id = ${row.id}::uuid then a.vendor_credit_id else a.bill_id end) as id,
                     coalesce(p.number, case when a.bill_id = ${row.id}::uuid then vc.number else ob.number end) as number,
                     a.applied_on::text as date, a.amount_cents::text as amount, a.removed_at is not null as removed
                from ledger.bill_payment_applications a
                left join ledger.bill_payments p on p.org_id = a.org_id and p.id = a.bill_payment_id
                left join ledger.bills vc on vc.org_id = a.org_id and vc.id = a.vendor_credit_id
                left join ledger.bills ob on ob.org_id = a.org_id and ob.id = a.bill_id
               where a.org_id = ${ctx.orgId}::uuid and (a.bill_id = ${row.id}::uuid or a.vendor_credit_id = ${row.id}::uuid)
               order by a.applied_on, a.created_at`,
        )
      : Promise.resolve({ rows: [] }),
    db.execute<{ id: string; number: string; entry_date: string; reverses: boolean }>(
      sql`select id, number, entry_date::text, reverses_entry_id is not null as reverses from ledger.journal_entries
           where org_id = ${ctx.orgId}::uuid and source_type in ('bill', 'vendor_credit') and source_id = ${row.id}::uuid order by posted_at, number`,
    ),
    db.execute<{
      id: string;
      verb: string;
      who: string | null;
      at: string;
      after: { note?: string; reason?: string; approver?: string; payOn?: string } | null;
    }>(
      sql`select a.id, a.verb, u.name as who, a.created_at::text as at, a.after from ledger.activity a left join core."user" u on u.id = a.actor_id
           where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'bill' and a.entity_id = ${row.id}::uuid order by a.created_at desc limit 50`,
    ),
  ]);
  const receipt = row.checks?.receipt ?? null;
  const pulseRepeat = await pulseRepeatOf(
    ctx,
    row,
    lineRows.rows.map((line) => line.category),
  );
  return {
    id: row.id,
    kind: row.kind,
    number: row.number,
    status: row.status,
    vendor: {
      id: row.vendor_id,
      name: row.vendor_name,
      isAgency: (row.vendor_kinds ?? []).includes('temp_agency'),
    },
    vendorRef: row.vendor_ref,
    billDate: row.bill_date,
    dueDate: row.due_date,
    termsId: row.terms_id,
    termsName: row.terms_name,
    payOn: row.pay_on,
    daysPastDue:
      row.kind === 'bill' && ['approved', 'scheduled'].includes(row.status) && row.due_date
        ? daysBetween(row.due_date, today)
        : null,
    memo: row.memo,
    totalCents: row.total,
    paidCents: row.paid,
    creditedCents: row.credited,
    balanceCents: row.balance,
    agencyWeekStart: row.agency_week_start,
    billedHours: row.billed_hours,
    version: row.version,
    lines: lineRows.rows.map((line) => {
      const check = receiptLines.get(line.id);
      return {
        id: line.id,
        description: line.description,
        accountId: line.account_id,
        accountLabel: line.account_label,
        quantity: line.quantity,
        unitPrice: line.unit_price,
        unitLabel: line.unit_label,
        amountCents: line.amount,
        customerId: line.customer_id,
        customerName: line.customer_name,
        wmsPoLineId: line.wms_po_line_id,
        wmsPoCode: line.wms_po_code,
        receipt: check ? { words: receiptLineWords(check), flagged: check.flags.length > 0 } : null,
      };
    }),
    files,
    receipt: receipt
      ? {
          flagged: receipt.flagged,
          checkedAt: receipt.checkedAt ?? null,
          toleranceBp: receipt.toleranceBp ?? settings.priceToleranceBp,
        }
      : null,
    wmsConnected: wms !== null,
    pulseRepeat,
    agency,
    approval: {
      approverId: row.approver_id,
      approverName: row.approver_name,
      requestedAt: row.approval_requested_at,
      approvedAt: row.approved_at,
      approvedByName: row.approved_by_name,
      autoApproved: row.auto_approved,
      enteredByName: row.entered_by_name,
      sentBack: row.sent_back_note
        ? { note: row.sent_back_note, byName: row.sent_back_by_name, at: row.sent_back_at }
        : null,
      cannotApprove: approveBlock,
      cannotPay: payBlock,
      ruleWords: approvalRuleWords(facts),
      isMine: row.approver_id === me,
    },
    voided: row.status === 'void' ? { at: row.voided_at, reason: row.void_reason } : null,
    payments: payments.rows.map((app) => ({
      applicationId: app.application_id,
      kind: app.kind,
      id: app.id,
      number: app.number,
      date: app.date,
      amountCents: app.amount,
      removed: app.removed,
    })),
    entries: entries.rows.map((entry) => ({
      id: entry.id,
      number: entry.number,
      entryDate: entry.entry_date,
      reverses: entry.reverses,
    })),
    timeline: timeline.rows.map((item) => ({
      id: item.id,
      verb: VERB_WORDS[item.verb] ?? 'Changed',
      who: item.who,
      at: item.at,
      note:
        item.after?.note ?? item.after?.reason ?? (item.after?.approver ? `To ${item.after.approver}` : null),
    })),
    today,
    seesAll: scope.all,
  };
});

/* ------------------------------------------------------------------ the bill form */

export interface BillFormData {
  readonly today: string;
  readonly vendors: readonly {
    readonly id: string;
    readonly name: string;
    readonly kinds: readonly string[];
    readonly termsId: string | null;
    readonly defaultAccountId: string | null;
    readonly defaultApproverId: string | null;
    readonly autoApprove: boolean;
  }[];
  readonly accounts: readonly { readonly id: string; readonly label: string; readonly group: string }[];
  readonly terms: readonly {
    readonly id: string;
    readonly name: string;
    readonly isDefault: boolean;
    readonly kind: TermsKind;
    readonly days: number | null;
    readonly dayOfMonth: number | null;
  }[];
  readonly customers: readonly { readonly id: string; readonly name: string }[];
  readonly approvers: readonly { readonly userId: string; readonly name: string }[];
  /** The warehouse can be read: a line's purchase order match shows (full or view only WMS). */
  readonly wmsConnected: boolean;
  /** A line can be matched to a new purchase order: WMS at full access (CR-4). */
  readonly wmsCanMatch: boolean;
  readonly autoApproveBelowCents: string | null;
  readonly ruleWords: string;
}

const GROUP_WORDS: Readonly<Record<string, string>> = {
  cost_of_service: 'Cost of service',
  expense: 'Expenses',
  fixed: 'Things you own',
  other_current: 'Things you own',
  other: 'Other',
};

export const billFormData = scoped(async function billFormData(ctx: DomainContext): Promise<BillFormData> {
  const access = await ledgerAccessFor(ctx);
  if (!access.rights.includes('bill:enter')) throw forbidden("Your Ledger role doesn't enter bills.");
  const [today, vendors, accounts, terms, customers, approvers, wms, settings, count] = await Promise.all([
    orgToday(ctx),
    db.execute<{
      id: string;
      name: string;
      kinds: string[];
      terms_id: string | null;
      default_account_id: string | null;
      default_approver_id: string | null;
      auto_approve: boolean | null;
    }>(
      sql`select v.id, v.name, v.kinds, p.terms_id, p.default_account_id, p.default_approver_id, p.auto_approve from core.vendors v
            left join ledger.vendor_profiles p on p.org_id = v.org_id and p.vendor_id = v.id
           where v.org_id = ${ctx.orgId}::uuid and v.archived_at is null and v.deleted_at is null order by lower(v.name)`,
    ),
    db.execute<{ id: string; label: string; subtype: string }>(
      sql`select id, number || ' ' || name as label, subtype from ledger.accounts
           where org_id = ${ctx.orgId}::uuid and archived_at is null and type in ('expense', 'asset', 'liability')
             and subtype not in ('bank', 'card', 'undeposited', 'receivable', 'payable', 'unbilled', 'sales_tax') order by number`,
    ),
    db.execute<{
      id: string;
      name: string;
      is_default: boolean;
      kind: TermsKind;
      days: number | null;
      day_of_month: number | null;
    }>(
      sql`select id, name, is_default, kind, days, day_of_month from ledger.terms where org_id = ${ctx.orgId}::uuid and active order by is_default desc, name`,
    ),
    db.execute<{ id: string; name: string }>(
      sql`select id, name from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null order by lower(name)`,
    ),
    approverOptions(ctx),
    wmsPurchaseSchema(ctx, 'read'),
    billSettings(db, ctx),
    approverCount(ctx),
  ]);
  // A view only WMS keeps the matches a bill has; a new match needs full access (CR-4).
  const wmsCanMatch =
    wms !== null &&
    (await orgSiblingLevel(ctx.orgId, ...integration('ledger.wms.purchase_orders', 'write'))) === 'full';
  return {
    today,
    vendors: vendors.rows.map((row) => ({
      id: row.id,
      name: row.name,
      kinds: row.kinds ?? [],
      termsId: row.terms_id,
      defaultAccountId: row.default_account_id,
      defaultApproverId: row.default_approver_id,
      autoApprove: Boolean(row.auto_approve),
    })),
    accounts: accounts.rows.map((row) => ({
      id: row.id,
      label: row.label,
      group: GROUP_WORDS[row.subtype] ?? 'Other',
    })),
    terms: terms.rows.map((row) => ({
      id: row.id,
      name: row.name,
      isDefault: row.is_default,
      kind: row.kind,
      days: row.days,
      dayOfMonth: row.day_of_month,
    })),
    customers: customers.rows,
    approvers,
    wmsConnected: wms !== null,
    wmsCanMatch,
    autoApproveBelowCents:
      settings.autoApproveBelowCents === null ? null : settings.autoApproveBelowCents.toString(),
    ruleWords: approvalRuleWords({ separateApproval: settings.separateApproval, approverCount: count }),
  };
});
