/**
 * The document streams of docs/ledger/SPEC.md 7.1 beyond the five setup lists: the three opening
 * streams of the migration (7.2: opening balances, open invoices, open bills) and the working
 * streams (draft invoices, draft bills, payments received, expenses, payroll journal). Bank lines
 * come in through Bank, which knows the account and the statement formats (CSV, OFX, QFX).
 *
 * Pure: each column's other header names (QuickBooks Online's A/R Aging Detail, Unpaid Bills and
 * Trial Balance exports among them), how a cell reads into canonical text (ISO dates, whole cents
 * as text, trimmed words), and which rows belong together (`invoice_ref`, `bill_ref`,
 * `payment_ref`, `pay_run_ref`). The import (`src/server/domain/doc-import.ts`) does the lookups.
 */
import type { MappableColumn } from '@/lib/csv/headers';
import type { LedgerRight } from '@/lib/permissions';
import { parseBankDate } from '@/lib/bank-statement';
import { parseMoney } from '@/lib/money';
import { cleanCell } from './cells';
import type { RowIssue } from './streams';

export const DOC_STREAMS = [
  'opening_balances',
  'open_invoices',
  'open_bills',
  'invoices',
  'bills',
  'payments',
  'expenses',
  'payroll_journal',
] as const;
export type DocStream = (typeof DOC_STREAMS)[number];

/** The three streams that make the opening (7.2). They post on the opening date. */
export const OPENING_STREAMS = [
  'opening_balances',
  'open_invoices',
  'open_bills',
] as const satisfies readonly DocStream[];
export type OpeningStream = (typeof OPENING_STREAMS)[number];

export function isDocStream(value: unknown): value is DocStream {
  return typeof value === 'string' && (DOC_STREAMS as readonly string[]).includes(value);
}

export const isOpeningStream = (stream: DocStream): stream is OpeningStream =>
  (OPENING_STREAMS as readonly string[]).includes(stream);

type Kind = 'text' | 'code' | 'date' | 'money' | 'number';

export interface DocColumn extends MappableColumn {
  readonly key: string;
  readonly label: string;
  readonly kind: Kind;
  readonly required?: boolean;
}

export interface DocStreamDef {
  readonly id: DocStream;
  readonly title: string;
  readonly file: string;
  /** One plain sentence: what a row does. */
  readonly does: string;
  readonly match: string;
  /** Rows with the same value here make one document (or one entry). Blank: each row on its own. */
  readonly groupBy: string | null;
  readonly right: LedgerRight;
  readonly columns: readonly DocColumn[];
}

const C = (
  key: string,
  label: string,
  kind: Kind,
  aliases: readonly string[] = [],
  required = false,
): DocColumn => ({ key, label, kind, aliases, required });

const CUSTOMER = [
  'customer',
  'customer name',
  'name',
  'client',
  'customer code',
  'customer id',
  'customer full name',
];
const VENDOR = ['vendor name', 'supplier', 'payee', 'name', 'vendor full name'];

export const DOC_STREAM_DEFS: Readonly<Record<DocStream, DocStreamDef>> = {
  opening_balances: {
    id: 'opening_balances',
    title: 'Opening balances',
    file: 'opening_balances.csv',
    does: 'A trial balance as of your opening date: one debit or credit per account. Leave out Money owed to you and Bills to pay; open invoices and bills make those.',
    match: 'By account number. One balanced entry for the whole file.',
    groupBy: null,
    right: 'journal:post',
    columns: [
      C(
        'account_number',
        'Account number',
        'code',
        ['account', 'account no', 'acct #', 'number', 'account code'],
        true,
      ),
      C('debit', 'Debit', 'money', ['debits', 'dr', 'debit amount']),
      C('credit', 'Credit', 'money', ['credits', 'cr', 'credit amount']),
      C('as_of', 'As of', 'date', ['date', 'as of date', 'balance date'], true),
    ],
  },
  open_invoices: {
    id: 'open_invoices',
    title: 'Open invoices',
    file: 'open_invoices.csv',
    does: 'Invoices your customers still owe from your old tool. Each keeps its number and dates for aging, and counts for what is still owed.',
    match: 'By invoice number.',
    groupBy: null,
    right: 'invoice:write',
    columns: [
      C(
        'invoice_number',
        'Invoice number',
        'code',
        ['num', 'no', 'number', 'invoice no', 'invoice #', 'ref no'],
        true,
      ),
      C('customer_code', 'Customer', 'text', CUSTOMER, true),
      C('issue_date', 'Issue date', 'date', ['date', 'invoice date', 'txn date', 'transaction date'], true),
      C('due_date', 'Due date', 'date', ['due', 'due on'], true),
      C('total', 'Total', 'money', ['amount', 'invoice amount', 'original amount', 'total amount'], true),
      C('balance', 'Balance', 'money', ['open balance', 'balance due', 'amount due', 'open amount'], true),
      C('po_number', 'PO number', 'text', ['po', 'po no', 'p.o. number']),
      C('memo', 'Memo', 'text', ['memo/description', 'description', 'note']),
    ],
  },
  open_bills: {
    id: 'open_bills',
    title: 'Open bills',
    file: 'open_bills.csv',
    does: 'Bills you still owe from your old tool. Each keeps its dates for aging and counts for what you owe.',
    match: 'By vendor and vendor reference, else a look alike on vendor, date and total.',
    groupBy: null,
    right: 'bill:enter',
    columns: [
      C('vendor', 'Vendor', 'text', VENDOR, true),
      C('vendor_ref', 'Vendor reference', 'code', [
        'num',
        'ref no',
        'bill no',
        'bill number',
        'invoice number',
        'reference',
      ]),
      C('bill_date', 'Bill date', 'date', ['date', 'txn date', 'transaction date'], true),
      C('due_date', 'Due date', 'date', ['due', 'due on'], true),
      C('total', 'Total', 'money', ['amount', 'original amount', 'bill amount'], true),
      C('balance', 'Balance', 'money', ['open balance', 'balance due', 'amount due'], true),
      C('memo', 'Memo', 'text', ['memo/description', 'description', 'note']),
    ],
  },
  invoices: {
    id: 'invoices',
    title: 'Draft invoices',
    file: 'invoices.csv',
    does: 'Each invoice ref becomes one draft invoice with its lines. Nothing is sent until a person checks and sends it.',
    match: 'By invoice ref plus line number.',
    groupBy: 'invoice_ref',
    right: 'invoice:write',
    columns: [
      C('invoice_ref', 'Invoice ref', 'code', ['ref', 'invoice', 'group', 'draft ref'], true),
      C('customer_code', 'Customer', 'text', CUSTOMER, true),
      C('issue_date', 'Issue date', 'date', ['date', 'invoice date'], true),
      C('terms', 'Terms', 'text', ['payment terms']),
      C('po_number', 'PO number', 'text', ['po', 'po no']),
      C('item_code', 'Item code', 'code', ['item', 'sku', 'product/service', 'product service']),
      C('description', 'Description', 'text', ['memo', 'line description']),
      C('quantity', 'Quantity', 'number', ['qty', 'units'], true),
      C('unit_price', 'Unit price', 'number', ['price', 'rate', 'sales price'], true),
      C('tax_rate', 'Tax rate', 'text', ['tax', 'sales tax', 'tax code']),
      C('account_number', 'Income account', 'text', ['account', 'income account', 'account number']),
    ],
  },
  bills: {
    id: 'bills',
    title: 'Draft bills',
    file: 'bills.csv',
    does: 'Each bill ref becomes one draft bill with its lines, waiting for approval like any bill.',
    match: 'By bill ref plus line number.',
    groupBy: 'bill_ref',
    right: 'bill:enter',
    columns: [
      C('bill_ref', 'Bill ref', 'code', ['ref', 'bill', 'group'], true),
      C('vendor', 'Vendor', 'text', VENDOR, true),
      C('vendor_ref', 'Vendor reference', 'code', ['ref no', 'bill no', 'vendor invoice', 'reference']),
      C('bill_date', 'Bill date', 'date', ['date'], true),
      C('due_date', 'Due date', 'date', ['due']),
      C('account_number', 'Account number', 'code', ['account', 'expense account', 'category'], true),
      C('description', 'Description', 'text', ['memo', 'line description']),
      C('amount', 'Amount', 'money', ['line amount', 'total'], true),
      C('customer_code', 'Customer', 'text', ['client', 'customer name', 'billable to']),
    ],
  },
  payments: {
    id: 'payments',
    title: 'Payments received',
    file: 'payments.csv',
    does: 'Each payment is recorded and applied to the invoices you name. Money not applied stays as a credit for the customer.',
    match: 'By payment ref, else a look alike on customer, date, amount and reference.',
    groupBy: 'payment_ref',
    right: 'payment:record',
    columns: [
      C('payment_ref', 'Payment ref', 'code', ['ref', 'payment', 'group']),
      C('customer_code', 'Customer', 'text', CUSTOMER, true),
      C('received_on', 'Received on', 'date', ['date', 'payment date', 'received'], true),
      C('method', 'Method', 'text', ['payment method', 'how paid']),
      C('reference', 'Reference', 'text', ['check number', 'check no', 'ref no', 'memo']),
      C('amount', 'Amount', 'money', ['payment amount', 'total'], true),
      C('apply_to_invoice', 'Apply to invoice', 'code', ['invoice', 'invoice number', 'applied to']),
      C('apply_amount', 'Apply amount', 'money', ['applied amount', 'amount applied']),
    ],
  },
  expenses: {
    id: 'expenses',
    title: 'Expenses',
    file: 'expenses.csv',
    does: 'Each expense ref becomes one expense you entered, as a draft for you to check and send for approval.',
    match: 'By expense ref, else a look alike on date, amount and merchant.',
    groupBy: 'expense_ref',
    right: 'expense:submit',
    columns: [
      C('expense_ref', 'Expense ref', 'code', ['ref', 'expense', 'group']),
      C('spent_on', 'Spent on', 'date', ['date', 'purchase date', 'transaction date'], true),
      C('kind', 'Kind', 'text', ['type', 'paid with', 'payment type'], true),
      C('paid_from_account', 'Paid from account', 'code', ['card account', 'card', 'paid from']),
      C('merchant', 'Merchant', 'text', ['payee', 'vendor', 'store']),
      C('account_number', 'Account number', 'code', ['account', 'category', 'expense account'], true),
      C('amount', 'Amount', 'money', ['total', 'line amount'], true),
      C('customer_code', 'Customer', 'text', ['client', 'billable to']),
      C('memo', 'Memo', 'text', ['note', 'description']),
    ],
  },
  payroll_journal: {
    id: 'payroll_journal',
    title: 'Payroll journal',
    file: 'payroll_journal.csv',
    does: 'Each pay run ref becomes one balanced entry from your payroll provider, dated its pay date.',
    match: 'By pay run ref (one balanced entry per run).',
    groupBy: 'pay_run_ref',
    right: 'journal:post',
    columns: [
      C('pay_run_ref', 'Pay run ref', 'code', ['pay run', 'run', 'payroll ref', 'check date ref'], true),
      C('pay_date', 'Pay date', 'date', ['date', 'check date', 'pay day'], true),
      C('account_number', 'Account number', 'code', ['account', 'gl account', 'account no'], true),
      C('debit', 'Debit', 'money', ['debits', 'dr']),
      C('credit', 'Credit', 'money', ['credits', 'cr']),
      C('memo', 'Memo', 'text', ['description', 'line memo']),
    ],
  },
};

/** One file row read into canonical text, with its problems. Money is whole cents as text; dates ISO. */
export interface DocRow {
  readonly rowNumber: number;
  readonly values: Readonly<Record<string, string>>;
  readonly issues: readonly RowIssue[];
}

const MAX_TEXT = 2000;

function readCell(
  column: DocColumn,
  raw: string,
  order: 'mdy' | 'dmy',
): { value: string } | { problem: string } {
  const text = cleanCell(raw);
  if (text === '') return column.required ? { problem: `${column.label} is needed.` } : { value: '' };
  if (column.kind === 'date') {
    const iso = parseBankDate(text, order);
    return iso
      ? { value: iso }
      : { problem: `${column.label} is not a date Ledger can read. Use 2026-11-30 or 11/30/2026.` };
  }
  if (column.kind === 'money') {
    const cents = parseMoney(text.replace(/^'/, ''));
    return cents === null
      ? { problem: `${column.label} is not an amount. Use 1234.50, $1,234.50 or (45.00).` }
      : { value: cents.toString() };
  }
  if (column.kind === 'number') {
    const cleaned = text.replace(/[$,]/g, '');
    return /^-?\d+(\.\d+)?$/.test(cleaned)
      ? { value: cleaned }
      : { problem: `${column.label} is not a number.` };
  }
  if (column.kind === 'code' && text.length > 60)
    return { problem: `${column.label} is longer than 60 letters.` };
  return text.length > MAX_TEXT ? { problem: `${column.label} is too long.` } : { value: text };
}

/** Day and month order for the whole file: 31/12/2026 anywhere means day first. */
export function fileDateOrder(
  stream: DocStream,
  rows: readonly { readonly cells: Readonly<Record<string, string>> }[],
): 'mdy' | 'dmy' {
  const dates = DOC_STREAM_DEFS[stream].columns.filter((column) => column.kind === 'date');
  for (const row of rows) {
    for (const column of dates) {
      const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec((row.cells[column.key] ?? '').trim());
      if (match && Number(match[1]) > 12 && Number(match[2]) <= 12) return 'dmy';
    }
  }
  return 'mdy';
}

/** Reads one row: each cell by its kind, then the stream's own row rules. */
export function readDocRow(
  stream: DocStream,
  rowNumber: number,
  cells: Readonly<Record<string, string>>,
  order: 'mdy' | 'dmy' = 'mdy',
): DocRow {
  const values: Record<string, string> = {};
  const issues: RowIssue[] = [];
  for (const column of DOC_STREAM_DEFS[stream].columns) {
    const read = readCell(column, cells[column.key] ?? '', order);
    if ('problem' in read) issues.push({ column: column.key, message: read.problem });
    else values[column.key] = read.value;
  }
  issues.push(...rowRules(stream, values));
  return { rowNumber, values, issues };
}

const big = (text: string | undefined): bigint => (text ? BigInt(text) : BigInt(0));

function rowRules(stream: DocStream, v: Readonly<Record<string, string>>): RowIssue[] {
  const out: RowIssue[] = [];
  const oneSide = () => {
    const debit = big(v.debit);
    const credit = big(v.credit);
    if (debit < BigInt(0) || credit < BigInt(0))
      out.push({
        column: debit < BigInt(0) ? 'debit' : 'credit',
        message: 'Type amounts of zero or more. Put a minus balance in the other column.',
      });
    else if (debit > BigInt(0) && credit > BigInt(0))
      out.push({ column: null, message: 'A row has a debit or a credit, not both.' });
  };
  if (stream === 'opening_balances' || stream === 'payroll_journal') oneSide();
  if (stream === 'open_invoices' || stream === 'open_bills') {
    if (v.total !== undefined && v.balance !== undefined) {
      const total = big(v.total);
      const balance = big(v.balance);
      if (balance <= BigInt(0))
        out.push({
          column: 'balance',
          message: 'Only open ones with something still owed come in. A balance of zero or less is left out.',
        });
      else if (total > BigInt(0) && balance > total)
        out.push({ column: 'balance', message: 'The balance is more than the total.' });
    }
    const date = stream === 'open_invoices' ? v.issue_date : v.bill_date;
    if (date && v.due_date && v.due_date < date)
      out.push({ column: 'due_date', message: 'The due date is before the date.' });
  }
  if (stream === 'payments') {
    if (v.amount !== undefined && big(v.amount) <= BigInt(0))
      out.push({ column: 'amount', message: 'A payment is more than zero.' });
    if (v.apply_amount && !v.apply_to_invoice)
      out.push({ column: 'apply_to_invoice', message: 'Name the invoice the amount applies to.' });
    if (v.apply_amount && big(v.apply_amount) <= BigInt(0))
      out.push({ column: 'apply_amount', message: 'An applied amount is more than zero.' });
  }
  if ((stream === 'bills' || stream === 'expenses') && v.amount !== undefined && big(v.amount) <= BigInt(0))
    out.push({ column: 'amount', message: 'Type an amount above zero.' });
  if (stream === 'invoices' && v.quantity !== undefined && Number(v.quantity) === 0)
    out.push({ column: 'quantity', message: 'A line needs a quantity.' });
  return out;
}

export interface DocGroup {
  /** The ref that ties the rows together, or `row <n>` when the stream has none. */
  readonly key: string;
  readonly rows: readonly DocRow[];
}

/** Groups rows by the stream's ref column, in file order. Rows with a blank ref stand alone. */
export function groupDocRows(stream: DocStream, rows: readonly DocRow[]): DocGroup[] {
  const by = DOC_STREAM_DEFS[stream].groupBy;
  const groups = new Map<string, DocRow[]>();
  for (const row of rows) {
    const ref = by ? (row.values[by] ?? '').trim() : '';
    const key = ref === '' ? `row ${row.rowNumber}` : ref.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()].map(([key, members]) => ({
    key: by && !key.startsWith('row ') ? (members[0]!.values[by] ?? key) : key,
    rows: members,
  }));
}

/** Debits less credits of rows with `debit` and `credit` columns. Zero means balanced. */
export function rowsGap(rows: readonly DocRow[]): bigint {
  return rows.reduce((sum, row) => sum + big(row.values.debit) - big(row.values.credit), BigInt(0));
}

/** The sum of a money column over rows that read without problems. */
export function sumColumn(rows: readonly DocRow[], column: string): bigint {
  return rows.reduce((sum, row) => sum + big(row.values[column]), BigInt(0));
}

/** "Checking 1000", "1000 Checking", "1000 · Checking" (QuickBooks): the account number in a cell, if any. */
export function accountNumberIn(text: string): string | null {
  const trimmed = text.trim();
  const lead = /^(\d[\w.]*)\b/.exec(trimmed);
  if (lead) return lead[1]!;
  const trail = /\(?(\d[\w.]*)\)?$/.exec(trimmed);
  return trail ? trail[1]! : null;
}

/** "Card", "company card", "credit card" read card; "own money", "reimbursement", "personal" read reimbursement. */
export function readExpenseKind(text: string): 'card' | 'reimbursement' | null {
  const key = text.trim().toLowerCase();
  if (['card', 'company card', 'credit card', 'debit card', 'corporate card'].includes(key)) return 'card';
  if (['own money', 'reimbursement', 'reimburse', 'personal', 'out of pocket', 'pay me back'].includes(key))
    return 'reimbursement';
  return null;
}
