/**
 * CSV import of the document streams (docs/ledger/SPEC.md 7.1, 7.2): opening balances, open
 * invoices and open bills for the opening, then draft invoices, draft bills, payments received,
 * expenses and payroll journals. The same three steps as the setup lists: check, look, bring in.
 *
 * The check plans every group of rows (one document or entry each) against Ledger, then tries
 * each new one through the real domain code inside a savepoint it rolls back, so a problem the
 * books would refuse shows at the check, not at the commit. The commit plans again from the raw
 * rows and writes everything in one transaction: all or nothing. A document already in Ledger is
 * never changed by a file ("already in Ledger, change it there"), so the same file twice brings
 * in nothing new. The opening streams add the migration checks of 7.2: the trial balance must
 * balance, open invoices and open bills must add up to the totals of the old books to the cent.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { DomainError, isDomainError, notFound } from '@/server/errors';
import { formatCents } from '@/lib/money';
import { parseCsv } from '@/lib/csv/parse';
import { mapHeaders } from '@/lib/csv/headers';
import { PAYMENT_METHODS, type PaymentMethod } from '@/lib/ledger-enums';
import {
  DOC_STREAM_DEFS,
  accountNumberIn,
  fileDateOrder,
  groupDocRows,
  readDocRow,
  readExpenseKind,
  rowsGap,
  sumColumn,
  type DocGroup,
  type DocRow,
  type DocStream,
} from '@/server/csv/doc-streams';
import type { RowIssue } from '@/server/csv/streams';
import { requireRight } from './access';
import { logActivity } from './activity';
import { createBillInTx } from './bills';
import { createExpenseInTx } from './expenses';
import { insertDraft, prepareDocument, takeBillTo } from './invoice-core';
import { nextNumber } from './numbering';
import { openingEntryId, readOpening, stableId } from './opening';
import { mayReadImport } from './payables-view';
import { recordPaymentInTx } from './payments';
import {
  asDomainError,
  openBillImported,
  openInvoiceImported,
  openingBalances,
  payrollImported,
  postEntry,
} from './posting';
import { actorUserId, isUuid, type DomainContext } from './_shared';
import { commitSetupImport, type ImportCounts } from './setup-import';

const MAX_FILE_CHARS = 10 * 1024 * 1024;
const ZERO = BigInt(0);

/** The total of the old books a file must add up to (open invoices, open bills), in cents. */
export interface DocImportOptions {
  readonly expectedCents?: string | null;
}

interface Lookups {
  readonly accounts: Map<
    string,
    { readonly id: string; readonly systemKey: string | null; readonly subtype: string | null }
  >;
  readonly customers: Map<string, string>;
  readonly vendors: Map<string, string>;
  /** Vendor names as written, by id. An imported bill keeps the name. */
  readonly vendorNames: Map<string, string>;
  readonly items: Map<string, string>;
  readonly taxRates: Map<string, string>;
  readonly terms: Map<string, string>;
  readonly openingDate: string | null;
  readonly finished: boolean;
}

async function loadLookups(tx: Transaction, ctx: DomainContext): Promise<Lookups> {
  const org = ctx.orgId;
  const accounts = await tx.execute<{
    id: string;
    number: string;
    system_key: string | null;
    subtype: string | null;
  }>(
    sql`select id, number, system_key, subtype from ledger.accounts where org_id = ${org}::uuid and archived_at is null`,
  );
  const customers = await tx.execute<{ id: string; code: string; name: string }>(
    sql`select id, code, name from core.customers where org_id = ${org}::uuid and deleted_at is null`,
  );
  const vendors = await tx.execute<{ id: string; name: string }>(
    sql`select id, name from core.vendors where org_id = ${org}::uuid and deleted_at is null and archived_at is null`,
  );
  const items = await tx.execute<{ id: string; code: string }>(
    sql`select id, code from ledger.items where org_id = ${org}::uuid and archived_at is null`,
  );
  const rates = await tx.execute<{ id: string; name: string }>(
    sql`select id, name from ledger.tax_rates where org_id = ${org}::uuid and archived_at is null`,
  );
  const terms = await tx.execute<{ id: string; name: string }>(
    sql`select id, name from ledger.terms where org_id = ${org}::uuid and active`,
  );
  const opening = await readOpening(tx, ctx);
  const customerMap = new Map<string, string>();
  for (const row of customers.rows) customerMap.set(row.name.toLowerCase(), row.id);
  for (const row of customers.rows) customerMap.set(row.code.toLowerCase(), row.id);
  return {
    accounts: new Map(
      accounts.rows.map((row) => [
        row.number.toLowerCase(),
        { id: row.id, systemKey: row.system_key, subtype: row.subtype },
      ]),
    ),
    customers: customerMap,
    vendors: new Map(vendors.rows.map((row) => [row.name.toLowerCase(), row.id])),
    vendorNames: new Map(vendors.rows.map((row) => [row.id, row.name])),
    items: new Map(items.rows.map((row) => [row.code.toLowerCase(), row.id])),
    taxRates: new Map(rates.rows.map((row) => [row.name.toLowerCase(), row.id])),
    terms: new Map(terms.rows.map((row) => [row.name.toLowerCase(), row.id])),
    openingDate: opening.openingDate,
    finished: opening.finishedMonth !== null,
  };
}

/** One document or entry the file makes, with what the check found. */
export interface PlannedGroup {
  readonly key: string;
  readonly rows: readonly DocRow[];
  readonly action: 'create' | 'unchanged' | 'error';
  readonly issues: readonly RowIssue[];
  readonly entityId: string | null;
  /** Writes the group. Set on create. */
  readonly apply: ((tx: Transaction, batchId: string) => Promise<string>) | null;
}

interface Plan {
  readonly groups: readonly PlannedGroup[];
  /** A whole file problem (a total that does not match): nothing comes in. */
  readonly refusal: string | null;
}

const problem = (message: string, column: string | null = null): RowIssue => ({ column, message });
const money = (cents: bigint): string => formatCents(cents);

type LookupAccount = {
  readonly id: string;
  readonly systemKey: string | null;
  readonly subtype: string | null;
};

function accountOf(lookups: Lookups, text: string | undefined): LookupAccount | null {
  const number = accountNumberIn(text ?? '');
  return (
    (number ? lookups.accounts.get(number.toLowerCase()) : undefined) ??
    lookups.accounts.get((text ?? '').trim().toLowerCase()) ??
    null
  );
}

const defaultRevenue = (lookups: Lookups): LookupAccount | null =>
  [...lookups.accounts.values()].find((account) => account.systemKey === 'default_revenue') ?? null;

const customerOf = (lookups: Lookups, text: string | undefined): string | null =>
  lookups.customers.get((text ?? '').trim().toLowerCase()) ?? null;
const vendorOf = (lookups: Lookups, text: string | undefined): string | null =>
  lookups.vendors.get((text ?? '').trim().toLowerCase()) ?? null;

function readMethod(text: string | undefined): PaymentMethod | null {
  const key = (text ?? '').trim().toLowerCase();
  if (key === '') return 'other';
  if ((PAYMENT_METHODS as readonly string[]).includes(key)) return key as PaymentMethod;
  if (key.includes('check') || key.includes('cheque')) return 'check';
  if (key.includes('ach') || key.includes('bank transfer') || key.includes('eft')) return 'ach';
  if (key.includes('wire')) return 'wire';
  if (key.includes('card') || key.includes('visa') || key.includes('mastercard') || key.includes('amex'))
    return 'card';
  if (key.includes('cash')) return 'cash';
  return null;
}

const first = (group: DocGroup): Readonly<Record<string, string>> => group.rows[0]!.values;

/* ------------------------------------------------------------------ planning by stream */

type Planner = (
  tx: Transaction,
  ctx: DomainContext,
  groups: readonly DocGroup[],
  lookups: Lookups,
  options: DocImportOptions,
) => Promise<Plan>;

const openingPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const rows = groups.flatMap((group) => group.rows);
  const issues: RowIssue[] = [];
  if (!lookups.openingDate) issues.push(problem('Set the opening date first, on the Opening page.'));
  if (lookups.finished) issues.push(problem('The opening is finished. Opening balances no longer change.'));
  const lines = rows.flatMap((row) => {
    const account = accountOf(lookups, row.values.account_number);
    const own: RowIssue[] = [];
    if (!account)
      own.push(
        problem(
          `No account numbered ${row.values.account_number ?? ''} in your chart of accounts. Import the chart first.`,
          'account_number',
        ),
      );
    else if (account.systemKey === 'ar')
      own.push(
        problem('Leave Money owed to you out. Your open invoices make that balance.', 'account_number'),
      );
    else if (account.systemKey === 'ap')
      own.push(problem('Leave Bills to pay out. Your open bills make that balance.', 'account_number'));
    if (lookups.openingDate && row.values.as_of && row.values.as_of !== lookups.openingDate)
      own.push(
        problem(`The date is ${row.values.as_of}, but your opening date is ${lookups.openingDate}.`, 'as_of'),
      );
    issues.push(...own.map((issue) => ({ ...issue, message: `Row ${row.rowNumber}: ${issue.message}` })));
    return account
      ? [
          {
            account: { id: account.id },
            debitCents: BigInt(row.values.debit || '0'),
            creditCents: BigInt(row.values.credit || '0'),
          },
        ]
      : [];
  });
  const gap = rowsGap(rows);
  const refusal =
    gap === ZERO
      ? null
      : `Debits and credits differ by ${money(gap < ZERO ? -gap : gap)}. A trial balance balances; check the file against your old books.`;
  const exists = await tx.execute<{ id: string }>(
    sql`select id from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and source_type = 'opening' and source_id = ${openingEntryId(ctx.orgId)}::uuid limit 1`,
  );
  const done = exists.rows[0]?.id ?? null;
  const rowIssues = rows.flatMap((row) => row.issues);
  const action = done ? 'unchanged' : issues.length > 0 || rowIssues.length > 0 ? 'error' : 'create';
  const openingDate = lookups.openingDate ?? '';
  return {
    refusal: done ? null : refusal,
    groups: [
      {
        key: 'Opening balances',
        rows,
        action,
        issues: done ? [] : issues,
        entityId: done,
        apply:
          action === 'create'
            ? async (inner) => {
                const activityId = await logActivity(inner, ctx, {
                  verb: 'opening.balances',
                  entityType: 'journal_entry',
                  after: { openingDate, lines: lines.length },
                });
                const posted = await postEntry(
                  inner,
                  ctx,
                  openingBalances({ id: openingEntryId(ctx.orgId), openingDate, lines }),
                  { activityId },
                );
                return posted.entryId;
              }
            : null,
      },
    ],
  };
};

function totalRefusal(
  groups: readonly PlannedGroup[],
  options: DocImportOptions,
  what: string,
): string | null {
  const expected = options.expectedCents ? BigInt(options.expectedCents) : null;
  if (expected === null)
    return `Type the total of ${what} in your old books, so Ledger can check the file adds up to it.`;
  const counted = groups
    .filter((group) => group.action !== 'error')
    .reduce((sum, group) => sum + sumColumn(group.rows, 'balance'), ZERO);
  const gap = counted - expected;
  if (gap === ZERO) return null;
  return `The file's balances add to ${money(counted)}, but your old books show ${money(expected)}: ${money(gap < ZERO ? -gap : gap)} ${gap < ZERO ? 'short' : 'over'}. Nothing comes in until they match to the cent.`;
}

const openInvoicesPlanner: Planner = async (tx, ctx, groups, lookups, options) => {
  const existing = await tx.execute<{ id: string; number: string; source_ref: string | null }>(
    sql`select id, number, source_ref from ledger.invoices where org_id = ${ctx.orgId}::uuid and kind = 'invoice' and number is not null and deleted_at is null`,
  );
  const byNumber = new Map(existing.rows.map((row) => [row.number.toLowerCase(), row]));
  const planned = groups.map((group): PlannedGroup => {
    const v = first(group);
    const issues: RowIssue[] = [...group.rows.flatMap((row) => row.issues)];
    const number = v.invoice_number ?? '';
    const found = byNumber.get(number.toLowerCase());
    if (found) {
      return found.source_ref === `open:${number}`
        ? { key: number, rows: group.rows, action: 'unchanged', issues: [], entityId: found.id, apply: null }
        : {
            key: number,
            rows: group.rows,
            action: 'error',
            issues: [problem(`Invoice ${number} is already in Ledger. Change it there.`, 'invoice_number')],
            entityId: found.id,
            apply: null,
          };
    }
    const customerId = customerOf(lookups, v.customer_code);
    if (!customerId)
      issues.push(
        problem(
          `No customer ${v.customer_code ?? ''} in Ledger. Import your customers first.`,
          'customer_code',
        ),
      );
    if (!lookups.openingDate) issues.push(problem('Set the opening date first, on the Opening page.'));
    else if (v.issue_date && v.issue_date > lookups.openingDate)
      issues.push(
        problem(
          `Dated after your opening date ${lookups.openingDate}. Enter it in Ledger as a new invoice.`,
          'issue_date',
        ),
      );
    if (lookups.finished) issues.push(problem('The opening is finished. Enter new invoices in Ledger.'));
    if (issues.length > 0 || !customerId)
      return { key: number, rows: group.rows, action: 'error', issues, entityId: null, apply: null };
    const openingDate = lookups.openingDate!;
    return {
      key: number,
      rows: group.rows,
      action: 'create',
      issues: [],
      entityId: null,
      apply: (inner, batchId) =>
        insertOpenInvoice(inner, ctx, { number, customerId, values: v, openingDate, batchId }),
    };
  });
  return { groups: planned, refusal: totalRefusal(planned, options, 'money owed to you') };
};

async function systemAccount(tx: Transaction, ctx: DomainContext, key: string): Promise<string> {
  const found = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = ${key}`,
  );
  if (!found.rows[0])
    throw new DomainError(
      'CONFLICT',
      'The chart of accounts is missing Opening balances (3900). Open Settings, Chart of accounts.',
    );
  return found.rows[0].id;
}

const memoOf = (
  memo: string | undefined,
  total: string | undefined,
  balance: string | undefined,
): string | null => {
  const parts = [
    memo?.trim() || null,
    total && balance && total !== balance
      ? `Brought over from your old books: total ${money(BigInt(total))}, still owed ${money(BigInt(balance))}.`
      : null,
  ];
  const text = parts.filter(Boolean).join(' ');
  return text === '' ? null : text.slice(0, 2000);
};

async function insertOpenInvoice(
  tx: Transaction,
  ctx: DomainContext,
  input: {
    readonly number: string;
    readonly customerId: string;
    readonly values: Readonly<Record<string, string>>;
    readonly openingDate: string;
    readonly batchId: string;
  },
): Promise<string> {
  const v = input.values;
  const balance = BigInt(v.balance!);
  const by = actorUserId(ctx);
  const equity = await systemAccount(tx, ctx, 'opening_equity');
  const inserted = await tx.execute<{ id: string }>(
    sql`insert into ledger.invoices (org_id, kind, number, status, customer_id, issue_date, due_date, po_number, memo, subtotal_cents, tax_cents, total_cents, balance_cents,
                                     sent_at, sent_by, source, source_ref, import_batch_id, created_by, updated_by)
        values (${ctx.orgId}::uuid, 'invoice', ${input.number}, 'sent', ${input.customerId}::uuid, ${v.issue_date}::date, ${v.due_date}::date, ${v.po_number || null},
                ${memoOf(v.memo, v.total, v.balance)}, ${balance.toString()}::bigint, 0, ${balance.toString()}::bigint, ${balance.toString()}::bigint,
                now(), ${by}::uuid, 'csv', ${`open:${input.number}`}, ${input.batchId}::uuid, ${by}::uuid, ${by}::uuid)
        returning id`,
  );
  const id = inserted.rows[0]!.id;
  await takeBillTo(tx, ctx, id);
  await tx.execute(
    sql`insert into ledger.invoice_lines (org_id, invoice_id, position, description, quantity, unit_price, amount_cents, account_id)
        values (${ctx.orgId}::uuid, ${id}::uuid, 0, 'Still owed from your old books', 1, ${(Number(balance) / 100).toFixed(2)}::numeric, ${balance.toString()}::bigint, ${equity}::uuid)`,
  );
  const activityId = await logActivity(tx, ctx, {
    verb: 'invoice.imported',
    entityType: 'invoice',
    entityId: id,
    after: { number: input.number, balanceCents: balance.toString(), openingDate: input.openingDate },
  });
  const posted = await postEntry(
    tx,
    ctx,
    openInvoiceImported({
      invoiceId: id,
      customerId: input.customerId,
      openingDate: input.openingDate,
      balanceCents: balance,
    }),
    { activityId },
  );
  await tx.execute(
    sql`update ledger.invoices set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  return id;
}

const openBillsPlanner: Planner = async (tx, ctx, groups, lookups, options) => {
  const existing = await tx.execute<{
    id: string;
    vendor_id: string;
    vendor_ref: string | null;
    source_ref: string | null;
  }>(
    sql`select id, vendor_id, vendor_ref, source_ref from ledger.bills where org_id = ${ctx.orgId}::uuid and deleted_at is null and status <> 'void'`,
  );
  const bySource = new Map(
    existing.rows.filter((row) => row.source_ref).map((row) => [row.source_ref!, row.id]),
  );
  const byRef = new Map(
    existing.rows
      .filter((row) => row.vendor_ref)
      .map((row) => [`${row.vendor_id}:${row.vendor_ref!.toLowerCase()}`, row.id]),
  );
  const planned = groups.map((group): PlannedGroup => {
    const v = first(group);
    const issues: RowIssue[] = [...group.rows.flatMap((row) => row.issues)];
    const vendorId = vendorOf(lookups, v.vendor);
    const label = v.vendor_ref
      ? `${v.vendor ?? ''} ${v.vendor_ref}`
      : `${v.vendor ?? ''} ${v.bill_date ?? ''}`;
    if (!vendorId)
      return {
        key: label,
        rows: group.rows,
        action: 'error',
        issues: [
          ...issues,
          problem(`No vendor ${v.vendor ?? ''} in Ledger. Import your vendors first.`, 'vendor'),
        ],
        entityId: null,
        apply: null,
      };
    const sourceRef = `open:${vendorId}:${(v.vendor_ref || `${v.bill_date}:${v.total}`).toLowerCase()}`;
    const done = bySource.get(sourceRef);
    if (done)
      return { key: label, rows: group.rows, action: 'unchanged', issues: [], entityId: done, apply: null };
    const same = v.vendor_ref ? byRef.get(`${vendorId}:${v.vendor_ref.toLowerCase()}`) : undefined;
    if (same)
      return {
        key: label,
        rows: group.rows,
        action: 'error',
        issues: [
          problem(
            `A bill from ${v.vendor} with reference ${v.vendor_ref} is already in Ledger. Change it there.`,
            'vendor_ref',
          ),
        ],
        entityId: same,
        apply: null,
      };
    if (!lookups.openingDate) issues.push(problem('Set the opening date first, on the Opening page.'));
    else if (v.bill_date && v.bill_date > lookups.openingDate)
      issues.push(
        problem(
          `Dated after your opening date ${lookups.openingDate}. Enter it in Ledger as a new bill.`,
          'bill_date',
        ),
      );
    if (lookups.finished) issues.push(problem('The opening is finished. Enter new bills in Ledger.'));
    if (issues.length > 0)
      return { key: label, rows: group.rows, action: 'error', issues, entityId: null, apply: null };
    const openingDate = lookups.openingDate!;
    return {
      key: label,
      rows: group.rows,
      action: 'create',
      issues: [],
      entityId: null,
      apply: (inner, batchId) =>
        insertOpenBill(inner, ctx, {
          vendorId,
          vendorName: lookups.vendorNames.get(vendorId)!,
          values: v,
          openingDate,
          batchId,
          sourceRef,
        }),
    };
  });
  return { groups: planned, refusal: totalRefusal(planned, options, 'bills to pay') };
};

async function insertOpenBill(
  tx: Transaction,
  ctx: DomainContext,
  input: {
    readonly vendorId: string;
    readonly vendorName: string;
    readonly values: Readonly<Record<string, string>>;
    readonly openingDate: string;
    readonly batchId: string;
    readonly sourceRef: string;
  },
): Promise<string> {
  const v = input.values;
  const balance = BigInt(v.balance!);
  const by = actorUserId(ctx);
  const equity = await systemAccount(tx, ctx, 'opening_equity');
  const number = await nextNumber(tx, ctx, 'bill');
  const inserted = await tx.execute<{ id: string }>(
    sql`insert into ledger.bills (org_id, kind, number, vendor_id, vendor_name, vendor_ref, bill_date, due_date, status, total_cents, paid_cents, credited_cents, balance_cents, memo,
                                  approved_at, approved_by, source, source_ref, import_batch_id, created_by, updated_by)
        values (${ctx.orgId}::uuid, 'bill', ${number}, ${input.vendorId}::uuid, ${input.vendorName}, ${v.vendor_ref || null}, ${v.bill_date}::date, ${v.due_date}::date, 'approved',
                ${balance.toString()}::bigint, 0, 0, ${balance.toString()}::bigint, ${memoOf(v.memo, v.total, v.balance)},
                now(), ${by}::uuid, 'csv', ${input.sourceRef}, ${input.batchId}::uuid, ${by}::uuid, ${by}::uuid)
        returning id`,
  );
  const id = inserted.rows[0]!.id;
  await tx.execute(
    sql`insert into ledger.bill_lines (org_id, bill_id, position, description, account_id, amount_cents)
        values (${ctx.orgId}::uuid, ${id}::uuid, 0, 'Still owed from your old books', ${equity}::uuid, ${balance.toString()}::bigint)`,
  );
  const activityId = await logActivity(tx, ctx, {
    verb: 'bill.imported',
    entityType: 'bill',
    entityId: id,
    after: {
      number,
      vendorRef: v.vendor_ref || null,
      balanceCents: balance.toString(),
      openingDate: input.openingDate,
    },
  });
  const posted = await postEntry(
    tx,
    ctx,
    openBillImported({
      billId: id,
      vendorId: input.vendorId,
      openingDate: input.openingDate,
      balanceCents: balance,
    }),
    { activityId },
  );
  await tx.execute(
    sql`update ledger.bills set last_entry_id = ${posted.entryId}::uuid, posting_seq = ${posted.postingSeq} where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  return id;
}

/**
 * What is already in Ledger for a working stream: rows this import made (by `source_ref`) and
 * documents by their Ledger number, so an exported file read back in is all unchanged.
 */
async function existingRefs(
  tx: Transaction,
  ctx: DomainContext,
  table: 'invoices' | 'bills' | 'payments' | 'expenses',
  prefix: string,
): Promise<Map<string, string>> {
  const found = await tx.execute<{ id: string; source_ref: string }>(
    sql`select id, source_ref from ${sql.raw(`ledger.${table}`)} where org_id = ${ctx.orgId}::uuid and source = 'csv' and source_ref like ${`${prefix}%`}`,
  );
  const numbers = await tx.execute<{ id: string; number: string }>(
    sql`select id, number from ${sql.raw(`ledger.${table}`)} where org_id = ${ctx.orgId}::uuid and number is not null`,
  );
  const out = new Map(numbers.rows.map((row) => [`${prefix}${row.number.toLowerCase()}`, row.id]));
  for (const row of found.rows) out.set(row.source_ref, row.id);
  return out;
}

/** Shared by the working streams: a group already in Ledger is unchanged; a group with problems is an error. */
function workingGroup(
  group: DocGroup,
  done: string | undefined,
  issues: RowIssue[],
  apply: PlannedGroup['apply'],
): PlannedGroup {
  if (done)
    return { key: group.key, rows: group.rows, action: 'unchanged', issues: [], entityId: done, apply: null };
  const all = [...group.rows.flatMap((row) => row.issues), ...issues];
  if (all.length > 0 || !apply)
    return { key: group.key, rows: group.rows, action: 'error', issues: all, entityId: null, apply: null };
  return { key: group.key, rows: group.rows, action: 'create', issues: [], entityId: null, apply };
}

const invoicesPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const refs = await existingRefs(tx, ctx, 'invoices', 'draft:');
  return {
    refusal: null,
    groups: groups.map((group) => {
      const v = first(group);
      const issues: RowIssue[] = [];
      const customerId = customerOf(lookups, v.customer_code);
      if (!customerId)
        issues.push(problem(`No customer ${v.customer_code ?? ''} in Ledger.`, 'customer_code'));
      const termsId = v.terms ? (lookups.terms.get(v.terms.toLowerCase()) ?? null) : null;
      if (v.terms && !termsId) issues.push(problem(`No terms named ${v.terms}.`, 'terms'));
      const lines = group.rows.map((row) => {
        const itemId = row.values.item_code
          ? (lookups.items.get(row.values.item_code.toLowerCase()) ?? null)
          : null;
        if (row.values.item_code && !itemId)
          issues.push(problem(`Row ${row.rowNumber}: no item ${row.values.item_code}.`, 'item_code'));
        const taxRateId = row.values.tax_rate
          ? (lookups.taxRates.get(row.values.tax_rate.toLowerCase()) ?? null)
          : null;
        if (row.values.tax_rate && !taxRateId)
          issues.push(problem(`Row ${row.rowNumber}: no tax rate ${row.values.tax_rate}.`, 'tax_rate'));
        const named = row.values.account_number ? accountOf(lookups, row.values.account_number) : null;
        if (row.values.account_number && !named)
          issues.push(
            problem(`Row ${row.rowNumber}: no account ${row.values.account_number}.`, 'account_number'),
          );
        // A line with neither an item nor an account goes to your main income account, as on a new invoice.
        const accountId = named?.id ?? (itemId ? null : (defaultRevenue(lookups)?.id ?? null));
        return {
          itemId,
          description: row.values.description ?? '',
          quantity: row.values.quantity ?? '1',
          unitPrice: row.values.unit_price ?? '0',
          accountId,
          taxRateId,
          serviceDate: null,
        };
      });
      const sourceRef = `draft:${group.key.toLowerCase()}`;
      const apply = customerId
        ? async (inner: Transaction, batchId: string) => {
            const doc = await prepareDocument(inner, ctx, {
              customerId,
              issueDate: v.issue_date ?? '',
              termsId,
              dueDate: null,
              poNumber: v.po_number || null,
              memo: null,
              internalNote: null,
              lines,
            });
            const id = await insertDraft(inner, ctx, 'invoice', doc, { source: 'csv', sourceRef });
            if (!id) throw new DomainError('CONFLICT', 'This draft is already in Ledger.');
            await inner.execute(
              sql`update ledger.invoices set import_batch_id = ${batchId}::uuid where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
            );
            await logActivity(inner, ctx, {
              verb: 'invoice.created',
              entityType: 'invoice',
              entityId: id,
              after: { source: 'csv', ref: group.key, totalCents: doc.totalCents.toString() },
            });
            return id;
          }
        : null;
      return workingGroup(group, refs.get(sourceRef), issues, apply);
    }),
  };
};

const billsPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const refs = await existingRefs(tx, ctx, 'bills', 'draft:');
  return {
    refusal: null,
    groups: groups.map((group) => {
      const v = first(group);
      const issues: RowIssue[] = [];
      const vendorId = vendorOf(lookups, v.vendor);
      if (!vendorId) issues.push(problem(`No vendor ${v.vendor ?? ''} in Ledger.`, 'vendor'));
      const lines = group.rows.map((row) => {
        const account = accountOf(lookups, row.values.account_number);
        if (!account)
          issues.push(
            problem(`Row ${row.rowNumber}: no account ${row.values.account_number ?? ''}.`, 'account_number'),
          );
        const customerId = row.values.customer_code ? customerOf(lookups, row.values.customer_code) : null;
        if (row.values.customer_code && !customerId)
          issues.push(
            problem(`Row ${row.rowNumber}: no customer ${row.values.customer_code}.`, 'customer_code'),
          );
        return {
          description: row.values.description ?? '',
          accountId: account?.id ?? '',
          quantity: null,
          unitPrice: null,
          amountCents: BigInt(row.values.amount || '0'),
          customerId,
        };
      });
      const sourceRef = `draft:${group.key.toLowerCase()}`;
      const apply = vendorId
        ? async (inner: Transaction, batchId: string) =>
            (
              await createBillInTx(
                inner,
                ctx,
                {
                  kind: 'bill',
                  vendorId,
                  vendorRef: v.vendor_ref || null,
                  billDate: v.bill_date ?? '',
                  dueDate: v.due_date || null,
                  termsId: null,
                  memo: null,
                  lines,
                },
                { source: 'csv', sourceRef, importBatchId: batchId, draftOnly: true },
              )
            ).id
        : null;
      return workingGroup(group, refs.get(sourceRef), issues, apply);
    }),
  };
};

const paymentsPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const refs = await existingRefs(tx, ctx, 'payments', 'pay:');
  const invoices = await tx.execute<{ id: string; number: string; customer_id: string }>(
    sql`select id, number, customer_id from ledger.invoices where org_id = ${ctx.orgId}::uuid and kind = 'invoice' and number is not null and deleted_at is null and status <> 'void'`,
  );
  const invoiceByNumber = new Map(invoices.rows.map((row) => [row.number.toLowerCase(), row]));
  return {
    refusal: null,
    groups: groups.map((group) => {
      const v = first(group);
      const issues: RowIssue[] = [];
      const customerId = customerOf(lookups, v.customer_code);
      if (!customerId)
        issues.push(problem(`No customer ${v.customer_code ?? ''} in Ledger.`, 'customer_code'));
      const method = readMethod(v.method);
      if (!method)
        issues.push(
          problem(`Ledger reads check, ACH, wire, card, cash or other, not ${v.method}.`, 'method'),
        );
      const amount = BigInt(v.amount || '0');
      const applications = group.rows
        .filter((row) => row.values.apply_to_invoice)
        .flatMap((row) => {
          const invoice = invoiceByNumber.get(row.values.apply_to_invoice!.toLowerCase());
          if (!invoice) {
            issues.push(
              problem(
                `Row ${row.rowNumber}: no invoice ${row.values.apply_to_invoice} in Ledger.`,
                'apply_to_invoice',
              ),
            );
            return [];
          }
          if (customerId && invoice.customer_id !== customerId)
            issues.push(
              problem(
                `Row ${row.rowNumber}: invoice ${invoice.number} belongs to another customer.`,
                'apply_to_invoice',
              ),
            );
          return [{ invoiceId: invoice.id, amountCents: BigInt(row.values.apply_amount || '0') }];
        });
      const applied = applications.reduce((sum, app) => sum + app.amountCents, ZERO);
      if (applied > amount)
        issues.push(
          problem(
            `The applied amounts add to ${money(applied)}, more than the payment of ${money(amount)}.`,
            'apply_amount',
          ),
        );
      const ref = v.payment_ref || `${v.customer_code}|${v.received_on}|${v.amount}|${v.reference ?? ''}`;
      const sourceRef = `pay:${ref.toLowerCase()}`;
      const apply =
        customerId && method
          ? async (inner: Transaction, batchId: string) => {
              const saved = await recordPaymentInTx(inner, ctx, {
                customerId,
                receivedOn: v.received_on ?? '',
                method,
                reference: v.reference || null,
                amountCents: amount,
                depositToAccountId: null,
                memo: null,
                applications,
              });
              await inner.execute(
                sql`update ledger.payments set source = 'csv', source_ref = ${sourceRef}, import_batch_id = ${batchId}::uuid where org_id = ${ctx.orgId}::uuid and id = ${saved.id}::uuid`,
              );
              return saved.id;
            }
          : null;
      return workingGroup(
        { ...group, key: v.payment_ref || `${v.customer_code} ${v.received_on}` },
        refs.get(sourceRef),
        issues,
        apply,
      );
    }),
  };
};

const expensesPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const refs = await existingRefs(tx, ctx, 'expenses', 'exp:');
  return {
    refusal: null,
    groups: groups.map((group) => {
      const v = first(group);
      const issues: RowIssue[] = [];
      const kind = readExpenseKind(v.kind ?? '');
      if (!kind)
        issues.push(
          problem('Kind is card (paid with a company card) or own money (paid back to the person).', 'kind'),
        );
      // A blank card account means the Company card account, as on a new expense.
      const defaultCard =
        [...lookups.accounts.values()].find((account) => account.systemKey === 'default_card') ?? null;
      const paidFrom = v.paid_from_account
        ? accountOf(lookups, v.paid_from_account)
        : kind === 'card'
          ? defaultCard
          : null;
      if (v.paid_from_account && !paidFrom)
        issues.push(problem(`No account ${v.paid_from_account}.`, 'paid_from_account'));
      else if (kind === 'card' && !paidFrom)
        issues.push(problem('Name the card account it was paid from, by number.', 'paid_from_account'));
      const lines = group.rows.map((row) => {
        const account = accountOf(lookups, row.values.account_number);
        if (!account)
          issues.push(
            problem(`Row ${row.rowNumber}: no account ${row.values.account_number ?? ''}.`, 'account_number'),
          );
        const customerId = row.values.customer_code ? customerOf(lookups, row.values.customer_code) : null;
        if (row.values.customer_code && !customerId)
          issues.push(
            problem(`Row ${row.rowNumber}: no customer ${row.values.customer_code}.`, 'customer_code'),
          );
        return {
          accountId: account?.id ?? '',
          amountCents: BigInt(row.values.amount || '0'),
          customerId,
          memo: row.values.memo || null,
        };
      });
      const amount = lines.reduce((sum, line) => sum + line.amountCents, ZERO);
      const ref = v.expense_ref || `${v.spent_on}|${v.merchant ?? ''}|${amount}`;
      const sourceRef = `exp:${ref.toLowerCase()}`;
      const apply = kind
        ? async (inner: Transaction, batchId: string) =>
            (
              await createExpenseInTx(
                inner,
                ctx,
                {
                  kind,
                  spentOn: v.spent_on ?? '',
                  merchant: v.merchant || null,
                  paidFromAccountId: kind === 'card' ? (paidFrom?.id ?? null) : null,
                  amountCents: amount,
                  memo: v.memo || null,
                  lines,
                },
                { source: 'csv', sourceRef, importBatchId: batchId },
              )
            ).id
        : null;
      return workingGroup(
        { ...group, key: v.expense_ref || `${v.spent_on} ${v.merchant ?? ''}`.trim() },
        refs.get(sourceRef),
        issues,
        apply,
      );
    }),
  };
};

const payrollPlanner: Planner = async (tx, ctx, groups, lookups) => {
  const found = await tx.execute<{ id: string; source_id: string }>(
    sql`select id, source_id from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and source_type = 'payroll' and source_id is not null`,
  );
  const posted = new Map(found.rows.map((row) => [row.source_id, row.id]));
  return {
    refusal: null,
    groups: groups.map((group) => {
      const v = first(group);
      const id = stableId(`ledger:payroll:${ctx.orgId}:${group.key.toLowerCase()}`);
      const issues: RowIssue[] = [];
      const dates = new Set(group.rows.map((row) => row.values.pay_date));
      if (dates.size > 1) issues.push(problem('Every row of a pay run has the same pay date.', 'pay_date'));
      const gap = rowsGap(group.rows);
      if (gap !== ZERO)
        issues.push(
          problem(`This pay run's debits and credits differ by ${money(gap < ZERO ? -gap : gap)}.`),
        );
      const lines = group.rows.flatMap((row) => {
        const account = accountOf(lookups, row.values.account_number);
        if (!account) {
          issues.push(
            problem(`Row ${row.rowNumber}: no account ${row.values.account_number ?? ''}.`, 'account_number'),
          );
          return [];
        }
        return [
          {
            account: { id: account.id },
            debitCents: BigInt(row.values.debit || '0'),
            creditCents: BigInt(row.values.credit || '0'),
            memo: row.values.memo || null,
          },
        ];
      });
      const apply = async (inner: Transaction) => {
        const activityId = await logActivity(inner, ctx, {
          verb: 'payroll.imported',
          entityType: 'journal_entry',
          after: { payRun: group.key, date: v.pay_date, lines: lines.length },
        });
        return (
          await postEntry(
            inner,
            ctx,
            payrollImported({ id, date: v.pay_date ?? '', memo: `Payroll ${group.key}`, lines }),
            { activityId },
          )
        ).entryId;
      };
      return workingGroup(group, posted.get(id), issues, apply);
    }),
  };
};

const PLANNERS: Readonly<Record<DocStream, Planner>> = {
  opening_balances: openingPlanner,
  open_invoices: openInvoicesPlanner,
  open_bills: openBillsPlanner,
  invoices: invoicesPlanner,
  bills: billsPlanner,
  payments: paymentsPlanner,
  expenses: expensesPlanner,
  payroll_journal: payrollPlanner,
};

/* ------------------------------------------------------------------ the steps */

interface FileRow {
  readonly rowNumber: number;
  readonly cells: Record<string, string>;
}

/** Reads a file into mapped rows. Throws a plain sentence when the file cannot be used at all. */
export function readDocFile(
  stream: DocStream,
  text: string,
): { rows: FileRow[]; headers: { header: string; column: string | null }[] } {
  if (text.length > MAX_FILE_CHARS)
    throw new DomainError('VALIDATION', 'This file is larger than 10 MB. Split it into smaller files.');
  const parsed = parseCsv(text);
  const fatal = parsed.problems.find((item) => item.level === 'error' && item.row === null);
  if (fatal) throw new DomainError('VALIDATION', fatal.message);
  if (parsed.headers.length === 0 || parsed.rows.length === 0)
    throw new DomainError('VALIDATION', 'This file has no rows under its header row.');
  const def = DOC_STREAM_DEFS[stream];
  const mapping = mapHeaders(parsed.headers, def.columns);
  if (mapping.missingRequired.length > 0) {
    throw new DomainError(
      'VALIDATION',
      `This file needs the column${mapping.missingRequired.length > 1 ? 's' : ''} ${mapping.missingRequired.join(', ')}. Check the header row against the columns listed above.`,
    );
  }
  const rows = parsed.rows
    .map((cells, index) => {
      const out: Record<string, string> = {};
      mapping.columns.forEach((column, position) => {
        if (column) out[column] = cells[position] ?? '';
      });
      return { rowNumber: parsed.rowNumbers[index] ?? index + 2, cells: out };
    })
    // QuickBooks reports end in a total row and blank lines: a row with every mapped cell empty, or a "Total" label, is not data.
    .filter(
      (row) =>
        Object.values(row.cells).some((cell) => cell.trim() !== '') &&
        !/^total\b/i.test(Object.values(row.cells)[0]?.trim() ?? ''),
    );
  if (rows.length === 0) throw new DomainError('VALIDATION', 'This file has no rows under its header row.');
  return {
    rows,
    headers: parsed.headers.map((header, index) => ({ header, column: mapping.columns[index] ?? null })),
  };
}

class RollBack extends Error {}

/** Plans the file and, for each new group, tries it in a savepoint that is rolled back: the books' own checks run at the check. */
async function planAndTry(
  tx: Transaction,
  ctx: DomainContext,
  stream: DocStream,
  rows: readonly FileRow[],
  options: DocImportOptions,
  tryWrites: boolean,
  batchId: string,
): Promise<Plan> {
  const order = fileDateOrder(stream, rows);
  const read = rows.map((row) => readDocRow(stream, row.rowNumber, row.cells, order));
  const lookups = await loadLookups(tx, ctx);
  const plan = await PLANNERS[stream](tx, ctx, groupDocRows(stream, read), lookups, options);
  if (!tryWrites) return plan;
  const groups: PlannedGroup[] = [];
  for (const group of plan.groups) {
    if (group.action !== 'create' || !group.apply) {
      groups.push(group);
      continue;
    }
    try {
      await tx.transaction(async (savepoint) => {
        await group.apply!(savepoint, batchId);
        throw new RollBack();
      });
    } catch (error) {
      if (error instanceof RollBack) {
        groups.push(group);
        continue;
      }
      const mapped = asDomainError(error);
      groups.push({
        ...group,
        action: 'error',
        apply: null,
        issues: [problem(isDomainError(mapped) ? mapped.message : 'The books refused this one.')],
      });
    }
  }
  return { groups, refusal: plan.refusal };
}

function tally(groups: readonly PlannedGroup[]): ImportCounts {
  const counts = { create: 0, update: 0, unchanged: 0, error: 0 };
  for (const group of groups) counts[group.action] += group.rows.length;
  return { ...counts, total: groups.reduce((sum, group) => sum + group.rows.length, 0) };
}

async function assertMayImport(ctx: DomainContext, stream: DocStream): Promise<void> {
  await requireRight(ctx, 'import:run');
  await requireRight(ctx, DOC_STREAM_DEFS[stream].right);
}

async function writeRows(
  tx: Transaction,
  ctx: DomainContext,
  batchId: string,
  groups: readonly PlannedGroup[],
  raw: ReadonlyMap<number, Record<string, string>>,
  refusal: string | null,
): Promise<void> {
  const values = groups.flatMap((group) =>
    group.rows.map((row) => {
      const issues = [
        ...(group.action === 'error' ? group.issues : []),
        ...(refusal ? [problem(refusal)] : []),
      ];
      return sql`(${ctx.orgId}::uuid, ${batchId}::uuid, ${row.rowNumber}, ${JSON.stringify(raw.get(row.rowNumber) ?? {})}::jsonb,
                  ${JSON.stringify({ key: group.key, changes: [] })}::jsonb, ${group.action}, ${JSON.stringify(issues)}::jsonb, ${group.entityId}::uuid)`;
    }),
  );
  for (let start = 0; start < values.length; start += 500) {
    await tx.execute(
      sql`insert into ledger.import_rows (org_id, batch_id, row_number, raw, parsed, action, messages, entity_id) values ${sql.join(values.slice(start, start + 500), sql`, `)}`,
    );
  }
}

/** The check step of a document import: plans and tries every group, keeps the batch, saves no record. */
export const checkDocImport = scoped(async function checkDocImport(
  ctx: DomainContext,
  input: {
    readonly stream: DocStream;
    readonly fileName: string | null;
    readonly text: string;
    readonly options?: DocImportOptions;
  },
): Promise<{ batchId: string; counts: ImportCounts }> {
  await assertMayImport(ctx, input.stream);
  const { rows, headers } = readDocFile(input.stream, input.text);
  const options: DocImportOptions = { expectedCents: input.options?.expectedCents ?? null };
  return db.transaction(async (tx) => {
    const fileHash = createHash('sha256').update(input.text).digest('hex');
    const batch = await tx.execute<{ id: string }>(
      sql`insert into ledger.import_batches (org_id, stream, file_name, file_size, file_hash, header, mapping, options, status, created_by)
          values (${ctx.orgId}::uuid, ${input.stream}, ${input.fileName?.slice(0, 200) ?? null}, ${input.text.length}, ${fileHash},
                  ${JSON.stringify(headers.map((use) => use.header))}::jsonb, ${JSON.stringify(headers.map((use) => use.column))}::jsonb, ${JSON.stringify(options)}::jsonb,
                  'checked', ${actorUserId(ctx)}::uuid)
          returning id`,
    );
    const batchId = batch.rows[0]!.id;
    const plan = await planAndTry(tx, ctx, input.stream, rows, options, true, batchId);
    const refusedGroups = plan.refusal
      ? plan.groups.map((group) =>
          group.action === 'create' ? { ...group, action: 'error' as const } : group,
        )
      : plan.groups;
    const counts = tally(refusedGroups);
    await writeRows(
      tx,
      ctx,
      batchId,
      refusedGroups,
      new Map(rows.map((row) => [row.rowNumber, row.cells])),
      plan.refusal,
    );
    await tx.execute(
      sql`update ledger.import_batches set total_rows = ${counts.total}, create_count = ${counts.create}, update_count = 0, unchanged_count = ${counts.unchanged}, error_count = ${counts.error}
           where org_id = ${ctx.orgId}::uuid and id = ${batchId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'import.checked',
      entityType: 'import_batch',
      entityId: batchId,
      meta: { stream: input.stream, ...counts, refusal: plan.refusal },
    });
    return { batchId, counts };
  });
});

/** The commit of a document import: plans again from the raw rows and writes every new group, all or nothing. */
export const commitDocImport = scoped(async function commitDocImport(
  ctx: DomainContext,
  batchId: string,
): Promise<ImportCounts> {
  if (!isUuid(batchId)) throw notFound('That import');
  const head = await db.execute<{
    stream: string;
    options: DocImportOptions | null;
    created_by: string | null;
  }>(
    sql`select stream, options, created_by from ledger.import_batches where org_id = ${ctx.orgId}::uuid and id = ${batchId}::uuid`,
  );
  const found = head.rows[0];
  if (!found || !(found.stream in DOC_STREAM_DEFS) || !(await mayReadImport(ctx))(found))
    throw notFound('That import');
  const stream = found.stream as DocStream;
  await assertMayImport(ctx, stream);
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`ledger:import:${ctx.orgId}:${stream}`}))`,
      );
      const locked = await tx.execute<{ status: string }>(
        sql`select status from ledger.import_batches where org_id = ${ctx.orgId}::uuid and id = ${batchId}::uuid for update`,
      );
      if (locked.rows[0]?.status !== 'checked')
        throw new DomainError(
          'CONFLICT',
          'This import is already done. Start a new one to bring the file in again.',
        );
      const raw = await tx.execute<{ row_number: number; raw: Record<string, string> }>(
        sql`select row_number, raw from ledger.import_rows where org_id = ${ctx.orgId}::uuid and batch_id = ${batchId}::uuid order by row_number`,
      );
      const plan = await planAndTry(
        tx,
        ctx,
        stream,
        raw.rows.map((row) => ({ rowNumber: row.row_number, cells: row.raw ?? {} })),
        found.options ?? {},
        false,
        batchId,
      );
      if (plan.refusal) throw new DomainError('VALIDATION', `${plan.refusal}`);
      const bad = plan.groups.filter((group) => group.action === 'error');
      if (bad.length > 0) {
        const rows = bad.reduce((sum, group) => sum + group.rows.length, 0);
        throw new DomainError(
          'VALIDATION',
          `${rows} row${rows === 1 ? ' has' : 's have'} a problem, so nothing was saved. Fix the file and check it again.`,
        );
      }
      const written: PlannedGroup[] = [];
      for (const group of plan.groups) {
        if (group.action !== 'create' || !group.apply) {
          written.push(group);
          continue;
        }
        const entityId = await group.apply(tx, batchId);
        written.push({ ...group, entityId });
      }
      for (const group of written) {
        for (const row of group.rows) {
          await tx.execute(sql`update ledger.import_rows set action = ${group.action}, messages = '[]'::jsonb, entity_id = ${group.entityId}::uuid, updated_at = now()
                                where org_id = ${ctx.orgId}::uuid and batch_id = ${batchId}::uuid and row_number = ${row.rowNumber}`);
        }
      }
      const counts = tally(written);
      await tx.execute(sql`update ledger.import_batches set status = 'committed', committed_at = now(), create_count = ${counts.create}, update_count = 0,
                                  unchanged_count = ${counts.unchanged}, skip_count = 0, error_count = 0, updated_at = now()
                            where org_id = ${ctx.orgId}::uuid and id = ${batchId}::uuid`);
      await logActivity(tx, ctx, {
        verb: 'import.committed',
        entityType: 'import_batch',
        entityId: batchId,
        meta: { stream, ...counts },
      });
      return counts;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});

/** Commits a checked import of any stream. Documents come in all or nothing (7.2): a skipped row would leave a total that no longer matches. */
export const commitImport = scoped(async function commitImport(
  ctx: DomainContext,
  batchId: string,
  options: { readonly skipBadRows: boolean },
): Promise<ImportCounts> {
  if (!isUuid(batchId)) throw notFound('That import');
  const found = await db.execute<{ stream: string }>(
    sql`select stream from ledger.import_batches where org_id = ${ctx.orgId}::uuid and id = ${batchId}::uuid`,
  );
  const stream = found.rows[0]?.stream ?? '';
  if (stream in DOC_STREAM_DEFS) return commitDocImport(ctx, batchId);
  return commitSetupImport(ctx, batchId, options);
});
