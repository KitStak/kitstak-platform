/**
 * Plain JSON shapes and shared constants of KitStak Ledger. Safe to import from client components
 * (`@kitstak/ledger-bridge/types`): no server code is reachable from this file.
 *
 * Money leaves the bridge as whole cents in decimal strings ("1598566"), as Ledger's API does
 * (docs/ledger/SPEC.md 2). A money field the reader may not see is `null` and the result carries
 * `moneyHidden: true`.
 */
import type { RoleAssignment } from '@kitstak/permissions/types';

/** Ledger roles, most to least powerful (SPEC 3.2). `none` means no access to Ledger. */
export const LEDGER_ROLES = [
  'owner',
  'admin',
  'bookkeeper',
  'approver',
  'viewer',
  'submitter',
  'none',
] as const;
export type LedgerRole = (typeof LEDGER_ROLES)[number];

export function isLedgerRole(value: unknown): value is LedgerRole {
  return typeof value === 'string' && (LEDGER_ROLES as readonly string[]).includes(value);
}

export const LEDGER_ROLE_LABELS: Readonly<Record<LedgerRole, string>> = {
  owner: 'Owner',
  admin: 'Admin',
  bookkeeper: 'Bookkeeper',
  approver: 'Approver',
  viewer: 'Viewer',
  submitter: 'Expense submitter',
  none: 'No access',
};

/** Rights are a table, not ranks, because approving and paying are kept apart (SPEC 3.3). */
export const LEDGER_RIGHTS = [
  'money:read',
  'ap:read',
  'ap:queue',
  'invoice:write',
  'payment:record',
  'collections:manage',
  'writeoff:approve',
  'bill:enter',
  'bill:approve',
  'bill:pay',
  'expense:submit',
  'expense:approve',
  'bank:reconcile',
  'journal:post',
  'period:close',
  'period:reopen',
  'settings:manage',
  'roles:manage',
  'sync:manage',
  'import:run',
  'export:run',
  'data:purge',
] as const;
export type LedgerRight = (typeof LEDGER_RIGHTS)[number];

/** Who a person is in Ledger. */
export interface LedgerAccess {
  readonly role: LedgerRole;
  /** `explicit`: a `ledger.member_roles` row. `org`: the organization role. */
  readonly source: 'explicit' | 'org';
  readonly rights: readonly LedgerRight[];
  /** May see a customer's balance outside Ledger (CRM, Portal): `money:read` or the per person switch. */
  readonly seesBalances: boolean;
  /** The central role assignments (`@kitstak/permissions`) the rights come from (T-08). */
  readonly assignments: readonly RoleAssignment[];
}

export interface LedgerReader {
  readonly orgId: string;
  readonly userId: string;
}

export type LedgerAvailability =
  { readonly available: true } | { readonly available: false; readonly reason: 'not_installed' | 'error' };

/** The one list of status words, used by Ledger, CRM, Pulse and Portal (SPEC section 0). */
export const LEDGER_STATUS_LABELS = {
  draft: 'Draft',
  sent: 'Sent',
  partially_paid: 'Part paid',
  paid: 'Paid',
  void: 'Void',
  overdue: 'Overdue',
  in_dispute: 'In dispute',
  open: 'Open',
  applied: 'Applied',
  approved: 'Approved',
  scheduled: 'Scheduled',
} as const;
export type LedgerStatus = keyof typeof LEDGER_STATUS_LABELS;

/** A read that could not answer: Ledger is not here, the person has no Ledger role, or it failed. */
export interface LedgerUnavailable {
  readonly available: false;
  readonly reason: 'not_installed' | 'no_access' | 'not_linked' | 'error';
}

/** One customer's money position (CRM Money tab, header line). */
export interface CustomerBalance {
  readonly available: true;
  readonly coreCustomerId: string;
  readonly moneyHidden: boolean;
  /** Open invoices less open credit notes less money received and not yet applied. */
  readonly balanceCents: string | null;
  readonly pastDueCents: string | null;
  readonly inDisputeCents: string | null;
  readonly openCount: number;
  readonly oldestOpen: {
    readonly number: string;
    readonly dueDate: string | null;
    readonly daysPastDue: number;
  } | null;
  readonly promise: {
    readonly date: string;
    readonly amountCents: string | null;
    readonly status: 'pending' | 'missed';
  } | null;
}

export interface CustomerBalances {
  readonly available: true;
  readonly moneyHidden: boolean;
  readonly byCustomer: Readonly<Record<string, CustomerBalance>>;
}

export interface OpenInvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly totalCents: string | null;
  readonly balanceCents: string | null;
  readonly status: 'sent' | 'partially_paid';
  readonly daysPastDue: number;
  /** Path inside Ledger; join with `ledgerUrls(base)` or the Ledger origin. */
  readonly path: string;
}

export interface OpenInvoices {
  readonly available: true;
  readonly moneyHidden: boolean;
  readonly invoices: readonly OpenInvoiceRow[];
}

export interface InvoiceForSource {
  readonly invoiceId: string;
  readonly number: string | null;
  readonly status: 'draft' | 'sent' | 'partially_paid' | 'paid' | 'void';
  readonly issueDate: string;
  readonly totalCents: string | null;
  readonly moneyHidden: boolean;
  readonly path: string;
}

/**
 * A WMS bill Ledger holds (F-125): only whether its live invoice is still a draft. No invoice number,
 * status or amount: the asker may have no Ledger role.
 */
export interface WmsBillInLedger {
  readonly draft: boolean;
}

/** Which WMS bills Ledger holds, by bill id (bills Ledger does not hold are left out). */
export interface WmsBillsInLedger {
  readonly available: true;
  readonly held: Readonly<Record<string, WmsBillInLedger>>;
}

/**
 * What it cost to keep the doors open over a date range (Portal overhead answer, docs/integration/OVERHEAD.md 4):
 * posted expense net (debit minus credit) on expense accounts in a company cost category, by entry date, sample
 * entries left out; the same lines as `/reports/overhead`. `byCategory` lists every company category in order,
 * zeros included. Amounts are null, and `moneyHidden` true, without `money:read`.
 */
export interface LedgerOverheadSummary {
  readonly available: true;
  readonly moneyHidden: boolean;
  readonly from: string;
  readonly to: string;
  readonly totalCents: number | null;
  readonly byCategory: readonly { readonly category: string; readonly cents: number | null }[];
  /** The Ledger report to open: `/reports/overhead`. */
  readonly path: string;
}

/** Portal home tiles. AR fields follow `money:read`, AP fields follow `ap:read`. */
export interface LedgerMoneyTiles {
  readonly available: true;
  readonly seesAr: boolean;
  readonly seesAp: boolean;
  readonly owedToYouCents: string | null;
  readonly pastDueCents: string | null;
  readonly pastDueCount: number | null;
  readonly billsDueSoonCents: string | null;
  readonly billsDueSoonCount: number | null;
  readonly billsPastDueCents: string | null;
  readonly billsPastDueCount: number | null;
}

export interface LedgerAttention {
  readonly available: true;
  readonly approvals: number;
  readonly promisesMissed: number;
  readonly syncProblems: number;
  readonly total: number;
}

/**
 * One customer with an invoice past due (CRM trigger "An account is past due by N days", SPEC 9.6).
 * A system read for a scheduled scan: days and counts only, never an amount.
 */
export interface PastDueCustomer {
  readonly coreCustomerId: string;
  /** Days past due of the oldest open invoice. */
  readonly daysPastDue: number;
  readonly pastDueCount: number;
}

/** CRM account item id to core customer id, by Ledger's own pointer (`customersForCrmItems`). */
export interface CrmItemCustomers {
  readonly available: true;
  readonly byItem: Readonly<Record<string, string>>;
}

export interface PastDueCustomers {
  readonly available: true;
  readonly customers: readonly PastDueCustomer[];
}

/** Counts behind the Portal guide steps (SPEC 10). */
export interface LedgerSetupSignals {
  readonly customers: number;
  readonly sentInvoices: number;
  readonly bills: number;
  readonly bankImports: number;
  readonly booksConnected: boolean;
}

/** One row of the Pulse feed (SPEC 9.4): revenue from invoice lines, cost from bill, expense and posted payroll lines. */
export interface PulseFeedRow {
  readonly kind: 'revenue' | 'cost';
  /** `ledger:line:<id>` for a document line, `ledger:journal-line:<id>` for a payroll journal line; stable for the life of the line. */
  readonly ref: string;
  readonly jobId: string | null;
  readonly clientCustomerId: string | null;
  readonly entryDate: string;
  readonly amountCents: string;
  /** Pulse cost category for cost rows; null for revenue. */
  readonly category: string | null;
  /** `job`, `client`, or `company` (a cost line with no tag on a company category account). */
  readonly scope: 'job' | 'client' | 'company';
  readonly label: string;
  /** WMS operation type of a line that came from a WMS bill, so Pulse's warehouse rule still applies. */
  readonly serviceLabel: string | null;
  readonly documentNumber: string | null;
}

export const LEDGER_EVENT_KINDS = [
  'wms_bill_sent',
  'wms_bill_changed',
  'crew_hours_approved',
  'pulse_month_changed',
  'pm_program_changed',
] as const;
export type LedgerEventKind = (typeof LEDGER_EVENT_KINDS)[number];

/** What one sent invoice collected so far. Cents are decimal strings. */
export interface PulseCollectionRow {
  readonly invoiceId: string;
  readonly customerId: string;
  readonly number: string | null;
  readonly issueDate: string;
  readonly currency: string;
  readonly totalCents: string;
  /** False once the invoice was voided or deleted: it no longer counts anywhere. */
  readonly live: boolean;
  /** Payments applied. Credits and write offs lower the balance and are not in here. */
  readonly collectedCents: string;
  readonly balanceCents: string;
}
