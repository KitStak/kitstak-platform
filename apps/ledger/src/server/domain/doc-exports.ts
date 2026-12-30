/**
 * Exports of the document streams and the books (docs/ledger/SPEC.md 7.1): invoices, bills,
 * payments and expenses in the columns their import reads (so a file brought back in is all
 * unchanged), open invoices and open bills for a move to other books, the journal, bank lines and
 * the audit log. "Download everything" puts every file this person may see into one ZIP.
 * Each export leaves out what the reader may not see and writes `export.run`.
 *
 * The ZIP is a stream (F-138): each file is read, deflated into the archive and let go before the
 * next is read, so the archive never sits in memory and the answer is not held to the 4.5 MB a
 * serverless function may send as one buffer. Reading stops at a time and a size limit;
 * README.txt, the last entry, says which files are in the ZIP.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { DomainError } from '@/server/errors';
import { centsCsv } from '@/lib/calc/report-math';
import { exportFileName, toCsv, type CsvCell } from '@/lib/csv/write';
import { exportEnding } from '@kitstak/export-archive/readme';
import { streamFromSink, ZipStream, type ZipSink } from '@kitstak/export-archive/zip-stream';
import { everythingReadme, type ReadmeFile } from '@/lib/export-readme';
import type { LedgerRight } from '@/lib/permissions';
import { DOC_STREAM_DEFS, type DocStream } from '@/server/csv/doc-streams';
import { SETUP_STREAMS, STREAMS } from '@/server/csv/streams';
import { mayLedger, ledgerAccessFor, requireRight } from './access';
import { isPayable, seesPayables } from './payables-view';
import { logActivity } from './activity';
import { auditLogCsv } from './report-reads';
import { exportSetupStream, STREAM_READ_RIGHT } from './setup-csv';
import type { DomainContext } from './_shared';

export interface BookExport {
  readonly id: string;
  readonly title: string;
  readonly file: string;
  readonly does: string;
  readonly right: LedgerRight;
}

const cols = (stream: DocStream): string[] => DOC_STREAM_DEFS[stream].columns.map((column) => column.key);

/** The files of the books, beyond the setup lists, in the order the export page lists them. */
export const BOOK_EXPORTS: readonly BookExport[] = [
  {
    id: 'invoices',
    title: 'Invoices',
    file: 'invoices.csv',
    does: 'Every invoice and draft with its lines. Reads back in through Import unchanged.',
    right: 'money:read',
  },
  {
    id: 'payments',
    title: 'Payments received',
    file: 'payments.csv',
    does: 'Every payment and the invoices it paid.',
    right: 'money:read',
  },
  {
    id: 'open_invoices',
    title: 'Open invoices',
    file: 'open_invoices.csv',
    does: 'What customers still owe, invoice by invoice, for a move to other books.',
    right: 'money:read',
  },
  {
    id: 'bills',
    title: 'Bills',
    file: 'bills.csv',
    does: 'Every bill and draft with its lines.',
    right: 'ap:read',
  },
  {
    id: 'open_bills',
    title: 'Open bills',
    file: 'open_bills.csv',
    does: 'What you still owe, bill by bill.',
    right: 'ap:read',
  },
  {
    id: 'expenses',
    title: 'Expenses',
    file: 'expenses.csv',
    does: 'Every expense with its lines.',
    right: 'ap:read',
  },
  {
    id: 'journal',
    title: 'Journal',
    file: 'journal.csv',
    does: 'Every line of every entry: the full record for your accountant.',
    right: 'money:read',
  },
  {
    id: 'bank_lines',
    title: 'Bank lines',
    file: 'bank_lines.csv',
    does: 'Every line from your bank and card statements, with what it matched.',
    right: 'money:read',
  },
  {
    id: 'audit_log',
    title: 'Audit log',
    file: 'audit_log.csv',
    does: 'Who did what and when, for the last year.',
    right: 'money:read',
  },
];

type Rows = { readonly headers: readonly string[]; readonly rows: readonly (readonly CsvCell[])[] };

async function invoicesRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    ref: string;
    customer: string;
    issue_date: string;
    terms: string | null;
    po_number: string | null;
    item: string | null;
    description: string;
    quantity: string;
    unit_price: string;
    rate: string | null;
    account: string | null;
  }>(
    sql`select coalesce(i.number, regexp_replace(i.source_ref, '^draft:', ''), i.id::text) as ref, c.code as customer, i.issue_date::text as issue_date, t.name as terms, i.po_number,
               it.code as item, l.description, l.quantity::text as quantity, l.unit_price::text as unit_price, r.name as rate, case when l.item_id is null then a.number end as account
          from ledger.invoices i
          join core.customers c on c.id = i.customer_id
          join ledger.invoice_lines l on l.org_id = i.org_id and l.invoice_id = i.id
          left join ledger.terms t on t.org_id = i.org_id and t.id = i.terms_id
          left join ledger.items it on it.org_id = i.org_id and it.id = l.item_id
          left join ledger.tax_rates r on r.org_id = i.org_id and r.id = l.tax_rate_id
          left join ledger.accounts a on a.org_id = i.org_id and a.id = l.account_id
         where i.org_id = ${ctx.orgId}::uuid and i.kind = 'invoice' and i.deleted_at is null and i.status <> 'void' and coalesce(i.source_ref, '') not like 'open:%'
         order by i.issue_date, i.number nulls last, l.position`,
  );
  return {
    headers: cols('invoices'),
    rows: result.rows.map((row) => [
      row.ref,
      row.customer,
      row.issue_date,
      row.terms ?? '',
      row.po_number ?? '',
      row.item ?? '',
      row.description,
      row.quantity,
      row.unit_price,
      row.rate ?? '',
      row.account ?? '',
    ]),
  };
}

async function openInvoicesRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    number: string;
    customer: string;
    issue_date: string;
    due_date: string | null;
    total: string;
    balance: string;
    po_number: string | null;
    memo: string | null;
  }>(
    sql`select i.number, c.code as customer, i.issue_date::text as issue_date, i.due_date::text as due_date, i.total_cents::text as total, i.balance_cents::text as balance, i.po_number, i.memo
          from ledger.invoices i join core.customers c on c.id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and i.kind = 'invoice' and i.status in ('sent', 'partially_paid') and i.balance_cents > 0 and i.deleted_at is null
         order by i.issue_date, i.number`,
  );
  return {
    headers: cols('open_invoices'),
    rows: result.rows.map((row) => [
      row.number,
      row.customer,
      row.issue_date,
      row.due_date ?? row.issue_date,
      centsCsv(row.total),
      centsCsv(row.balance),
      row.po_number ?? '',
      row.memo ?? '',
    ]),
  };
}

/**
 * `vendor` is the name the vendor has today, because the import finds the vendor by it. The name the
 * vendor had when the bill was approved or imported is the last column, which the import does not read.
 */
async function billsRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    ref: string;
    vendor: string;
    vendor_ref: string | null;
    bill_date: string;
    due_date: string | null;
    account: string;
    description: string;
    amount: string;
    customer: string | null;
    vendor_at_approval: string | null;
  }>(
    sql`select coalesce(b.number, b.id::text) as ref, v.name as vendor, b.vendor_name as vendor_at_approval, b.vendor_ref, b.bill_date::text as bill_date, b.due_date::text as due_date, a.number as account, l.description,
               l.amount_cents::text as amount, c.code as customer
          from ledger.bills b
          join core.vendors v on v.id = b.vendor_id
          join ledger.bill_lines l on l.org_id = b.org_id and l.bill_id = b.id
          join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
          left join core.customers c on c.id = l.customer_id
         where b.org_id = ${ctx.orgId}::uuid and b.kind = 'bill' and b.deleted_at is null and b.status <> 'void' and coalesce(b.source_ref, '') not like 'open:%'
         order by b.bill_date, b.number, l.position`,
  );
  return {
    headers: [...cols('bills'), 'vendor_at_approval'],
    rows: result.rows.map((row) => [
      row.ref,
      row.vendor,
      row.vendor_ref ?? '',
      row.bill_date,
      row.due_date ?? '',
      row.account,
      row.description,
      centsCsv(row.amount),
      row.customer ?? '',
      row.vendor_at_approval ?? '',
    ]),
  };
}

async function openBillsRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    vendor: string;
    vendor_ref: string | null;
    bill_date: string;
    due_date: string | null;
    total: string;
    balance: string;
    memo: string | null;
  }>(
    sql`select v.name as vendor, b.vendor_ref, b.bill_date::text as bill_date, b.due_date::text as due_date, b.total_cents::text as total, b.balance_cents::text as balance, b.memo
          from ledger.bills b join core.vendors v on v.id = b.vendor_id
         where b.org_id = ${ctx.orgId}::uuid and b.kind = 'bill' and b.status in ('approved', 'scheduled') and b.balance_cents > 0 and b.deleted_at is null
         order by b.bill_date, b.number`,
  );
  return {
    headers: cols('open_bills'),
    rows: result.rows.map((row) => [
      row.vendor,
      row.vendor_ref ?? '',
      row.bill_date,
      row.due_date ?? row.bill_date,
      centsCsv(row.total),
      centsCsv(row.balance),
      row.memo ?? '',
    ]),
  };
}

async function paymentsRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    number: string;
    customer: string;
    received_on: string;
    method: string;
    reference: string | null;
    amount: string;
    invoice: string | null;
    applied: string | null;
  }>(
    sql`select p.number, c.code as customer, p.received_on::text as received_on, p.method, p.reference, p.amount_cents::text as amount, i.number as invoice, a.amount_cents::text as applied
          from ledger.payments p
          join core.customers c on c.id = p.customer_id
          left join ledger.payment_applications a on a.org_id = p.org_id and a.payment_id = p.id and a.removed_at is null
          left join ledger.invoices i on i.org_id = a.org_id and i.id = a.invoice_id
         where p.org_id = ${ctx.orgId}::uuid and p.kind = 'received'
         order by p.received_on, p.number, i.number`,
  );
  return {
    headers: cols('payments'),
    rows: result.rows.map((row) => [
      row.number,
      row.customer,
      row.received_on,
      row.method,
      row.reference ?? '',
      centsCsv(row.amount),
      row.invoice ?? '',
      row.applied ? centsCsv(row.applied) : '',
    ]),
  };
}

async function expensesRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    number: string;
    spent_on: string;
    kind: string;
    paid_from: string | null;
    merchant: string | null;
    account: string;
    amount: string;
    customer: string | null;
    memo: string | null;
  }>(
    sql`select x.number, x.spent_on::text as spent_on, x.kind, pa.number as paid_from, x.merchant, a.number as account, l.amount_cents::text as amount, c.code as customer, coalesce(l.memo, x.memo) as memo
          from ledger.expenses x
          join ledger.expense_lines l on l.org_id = x.org_id and l.expense_id = x.id
          join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
          left join ledger.accounts pa on pa.org_id = x.org_id and pa.id = x.paid_from_account_id
          left join core.customers c on c.id = l.customer_id
         where x.org_id = ${ctx.orgId}::uuid and x.deleted_at is null and x.status <> 'void'
         order by x.spent_on, x.number, l.position`,
  );
  return {
    headers: cols('expenses'),
    rows: result.rows.map((row) => [
      row.number,
      row.spent_on,
      row.kind === 'card' ? 'card' : 'own money',
      row.paid_from ?? '',
      row.merchant ?? '',
      row.account,
      centsCsv(row.amount),
      row.customer ?? '',
      row.memo ?? '',
    ]),
  };
}

async function journalRows(ctx: DomainContext): Promise<Rows> {
  const payables = await seesPayables(ctx);
  const result = await db.execute<{
    number: string;
    entry_date: string;
    source_type: string;
    memo: string | null;
    account: string;
    name: string;
    debit: string;
    credit: string;
    line_memo: string | null;
    customer: string | null;
    vendor: string | null;
    for_vendor: boolean;
  }>(
    sql`select e.number, e.entry_date::text as entry_date, e.source_type, e.memo, a.number as account, a.name, l.debit_cents::text as debit, l.credit_cents::text as credit, l.memo as line_memo,
               c.code as customer, v.name as vendor, l.vendor_id is not null as for_vendor
          from ledger.journal_entries e
          join ledger.journal_lines l on l.org_id = e.org_id and l.entry_id = e.id
          join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
          left join core.customers c on c.id = l.customer_id
          left join core.vendors v on v.id = l.vendor_id
         where e.org_id = ${ctx.orgId}::uuid
         order by e.entry_date, e.number, l.line_no`,
  );
  return {
    headers: [
      'entry_number',
      'entry_date',
      'source',
      'entry_memo',
      'account_number',
      'account_name',
      'debit',
      'credit',
      'line_memo',
      'customer_code',
      'vendor',
    ],
    rows: result.rows.map((row) => {
      const hidden = !payables && isPayable(row.source_type);
      return [
        row.number,
        row.entry_date,
        row.source_type,
        hidden ? '' : (row.memo ?? ''),
        row.account,
        row.name,
        centsCsv(row.debit, true),
        centsCsv(row.credit, true),
        hidden || (!payables && row.for_vendor) ? '' : (row.line_memo ?? ''),
        row.customer ?? '',
        payables ? (row.vendor ?? '') : '',
      ];
    }),
  };
}

async function bankRows(ctx: DomainContext): Promise<Rows> {
  const result = await db.execute<{
    account: string;
    posted_on: string;
    description: string;
    amount: string;
    check_number: string | null;
    status: string;
    note: string | null;
  }>(
    sql`select ba.name as account, l.posted_on::text as posted_on, l.description, l.amount_cents::text as amount, l.check_number, l.status, l.note
          from ledger.bank_lines l join ledger.bank_accounts ba on ba.org_id = l.org_id and ba.id = l.bank_account_id
         where l.org_id = ${ctx.orgId}::uuid
         order by ba.name, l.posted_on, l.id`,
  );
  return {
    headers: ['bank_account', 'date', 'description', 'amount', 'check_number', 'status', 'note'],
    rows: result.rows.map((row) => [
      row.account,
      row.posted_on,
      row.description,
      centsCsv(row.amount),
      row.check_number ?? '',
      row.status === 'not_ours' ? 'not ours' : row.status,
      row.note ?? '',
    ]),
  };
}

const READERS: Readonly<Record<string, (ctx: DomainContext) => Promise<Rows>>> = {
  invoices: invoicesRows,
  open_invoices: openInvoicesRows,
  bills: billsRows,
  open_bills: openBillsRows,
  payments: paymentsRows,
  expenses: expensesRows,
  journal: journalRows,
  bank_lines: bankRows,
};

async function oneFile(
  ctx: DomainContext,
  item: BookExport,
): Promise<{ fileName: string; csv: string; rows: number }> {
  if (item.id === 'audit_log') {
    const yearAgo = new Date(Date.now() - 366 * 86_400_000).toISOString().slice(0, 10);
    const file = await auditLogCsv(ctx, { from: yearAgo });
    return { ...file, rows: file.csv.split('\n').length - 2 };
  }
  const data = await READERS[item.id]!(ctx);
  return {
    fileName: exportFileName(item.id, ctx.orgSlug),
    csv: toCsv(data.headers, data.rows),
    rows: data.rows.length,
  };
}

/** One file of the books, by its file name. */
export const exportBookFile = scoped(async function exportBookFile(
  ctx: DomainContext,
  file: string,
): Promise<{ fileName: string; csv: string }> {
  await requireRight(ctx, 'export:run');
  const item = BOOK_EXPORTS.find((candidate) => candidate.file === file);
  if (!item) throw new DomainError('NOT_FOUND', 'There is no export by that name.');
  await requireRight(ctx, item.right);
  const out = await oneFile(ctx, item);
  if (item.id !== 'audit_log')
    await logActivity(db, ctx, {
      verb: 'export.run',
      entityType: 'export',
      meta: { stream: item.id, rows: out.rows },
    });
  return { fileName: out.fileName, csv: out.csv };
});

/** Plain ZIP holds 4 GB per archive: stop well before. */
export const EXPORT_MAX_BYTES = 3_500_000_000;
/** The route may run for 300 seconds: stop reading at 240 so the archive always closes properly. */
export const EXPORT_MAX_MS = 240_000;
/** A file is handed to the archive in pieces of this many characters. */
const PIECE = 1 << 16;

const encoder = new TextEncoder();

export interface ExportEverythingOptions {
  /** Tests pass short limits. */
  readonly maxMs?: number;
  readonly maxBytes?: number;
}

/**
 * Every file this person may see, setup lists and books, in one ZIP.
 *
 * The right, the list of files and the activity row all happen before the first byte, so a refusal
 * is still a plain 403 and an export is on record even when the download is cancelled.
 */
export const exportEverything = scoped(async function exportEverything(
  ctx: DomainContext,
  options: ExportEverythingOptions = {},
): Promise<{ fileName: string; body: ReadableStream<Uint8Array>; files: readonly string[] }> {
  // The limit counts from here: what is read before the first byte takes time too.
  const deadline = Date.now() + (options.maxMs ?? EXPORT_MAX_MS);
  await requireRight(ctx, 'export:run');
  const access = await ledgerAccessFor(ctx);
  const may = (right: LedgerRight): boolean => mayLedger(ctx, access, right);
  const plan: { readonly name: string; readonly read: () => Promise<string> }[] = [];
  for (const stream of SETUP_STREAMS) {
    if (!may(STREAM_READ_RIGHT[stream])) continue;
    plan.push({ name: STREAMS[stream].file, read: async () => (await exportSetupStream(ctx, stream)).csv });
  }
  for (const item of BOOK_EXPORTS) {
    if (!may(item.right)) continue;
    plan.push({ name: item.file, read: async () => (await oneFile(ctx, item)).csv });
  }
  const files = plan.map((entry) => entry.name);
  await logActivity(db, ctx, {
    verb: 'export.run',
    entityType: 'export',
    meta: { stream: 'everything', files },
  });
  const madeAt = new Date();
  const maxBytes = options.maxBytes ?? EXPORT_MAX_BYTES;

  const writeArchive = async (sink: ZipSink): Promise<void> => {
    const zip = new ZipStream(sink, madeAt);
    const done: ReadmeFile[] = [];
    for (const entry of plan) {
      // A file is read whole, so the limits are looked at between files.
      if (done.length > 0 && (Date.now() > deadline || zip.bytesWritten > maxBytes)) {
        done.push({ name: entry.name, state: 'skipped' });
        continue;
      }
      let csv: string;
      try {
        csv = `﻿${(await entry.read()).replace(/^﻿/, '')}`;
      } catch (error) {
        // The answer has begun, so an error can only be told inside the archive. Go on with the rest.
        console.error('[ledger] export everything: a file could not be read', {
          orgId: ctx.orgId,
          file: entry.name,
          error,
        });
        done.push({ name: entry.name, state: 'failed' });
        continue;
      }
      await zip.file(entry.name, async (push) => {
        let at = 0;
        while (at < csv.length) {
          let end = Math.min(csv.length, at + PIECE);
          // Never split a pair of surrogates between two pieces.
          const code = csv.charCodeAt(end - 1);
          if (end < csv.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
          await push(encoder.encode(csv.slice(at, end)));
          at = end;
        }
      });
      done.push({ name: entry.name, state: 'complete' });
    }
    // The last entry, because it reports how the reading went.
    await zip.text('README.txt', everythingReadme({ orgName: ctx.orgSlug, madeAt, files: done }));
    await zip.end(exportEnding(done));
  };

  // Started here, inside the workspace scope: every later read of the stream keeps that scope.
  const body = streamFromSink(async (sink) => {
    try {
      await writeArchive(sink);
    } catch (error) {
      console.error('[ledger] export everything stopped', { orgId: ctx.orgId, error });
      throw error;
    }
  });
  return { fileName: `ledger-${ctx.orgSlug}-${madeAt.toISOString().slice(0, 10)}.zip`, body, files };
});
