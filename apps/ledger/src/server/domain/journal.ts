/**
 * The Journal screen (docs/ledger/SPEC.md 4.3, 6): every entry with its lines, its source and who
 * posted it, plus manual entries (`journal:post`) and reversing a manual entry. Debit and credit
 * are words for this screen, the chart of accounts and reports only. Entries are never edited:
 * a mistake is fixed by a reversing entry.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { isIsoDate } from '@/lib/dates';
import type { JournalSourceType } from '@/lib/ledger-enums';
import { requireRight } from './access';
import { logActivity } from './activity';
import { isPayable, seesPayables } from './payables-view';
import { manualEntry } from './posting-rules';
import { asDomainError, postEntry, reverseEntry } from './posting';
import { assertMonthOpen } from './invoice-core';
import { isUuid, textOrNull, type DomainContext } from './_shared';

export interface JournalListRow {
  readonly id: string;
  readonly number: string;
  readonly entryDate: string;
  readonly sourceType: JournalSourceType;
  readonly sourceId: string | null;
  /** The document's number when there is one (INV-1042). */
  readonly sourceLabel: string | null;
  readonly memo: string | null;
  readonly totalCents: string;
  readonly reversesNumber: string | null;
  readonly postedBy: string | null;
  readonly postedAt: string;
}

const SOURCE_LABEL = sql`case when e.source_type in ('invoice', 'credit_note') then (select i.number from ledger.invoices i where i.org_id = e.org_id and i.id = e.source_id)
  when e.source_type in ('bill', 'vendor_credit') then (select b.number from ledger.bills b where b.org_id = e.org_id and b.id = e.source_id)
  when e.source_type in ('expense', 'reimbursement') then (select x.number from ledger.expenses x where x.org_id = e.org_id and x.id = e.source_id)
  when e.source_type = 'reimbursement_payment' then (select r.number from ledger.reimbursement_payments r where r.org_id = e.org_id and r.id = e.source_id) end`;

export const listJournal = scoped(async function listJournal(
  ctx: DomainContext,
  filter: {
    readonly from?: string | null;
    readonly to?: string | null;
    readonly source?: string | null;
    readonly accountId?: string | null;
    readonly limit?: number;
  } = {},
): Promise<readonly JournalListRow[]> {
  await requireRight(ctx, 'money:read');
  const payables = await seesPayables(ctx);
  const from = filter.from && isIsoDate(filter.from) ? sql`and e.entry_date >= ${filter.from}::date` : sql``;
  const to = filter.to && isIsoDate(filter.to) ? sql`and e.entry_date <= ${filter.to}::date` : sql``;
  const source = filter.source ? sql`and e.source_type = ${filter.source}` : sql``;
  const account =
    filter.accountId && /^[0-9a-f-]{36}$/i.test(filter.accountId)
      ? sql`and exists (select 1 from ledger.journal_lines a where a.org_id = e.org_id and a.entry_id = e.id and a.account_id = ${filter.accountId}::uuid)`
      : sql``;
  const result = await db.execute<{
    id: string;
    number: string;
    entry_date: string;
    source_type: JournalSourceType;
    source_id: string | null;
    source_label: string | null;
    memo: string | null;
    total: string;
    reverses: string | null;
    posted_by: string | null;
    posted_at: string;
  }>(
    sql`select e.id, e.number, e.entry_date::text, e.source_type, e.source_id, ${SOURCE_LABEL} as source_label, e.memo,
               (select coalesce(sum(l.debit_cents), 0) from ledger.journal_lines l where l.org_id = e.org_id and l.entry_id = e.id)::text as total,
               r.number as reverses, u.name as posted_by, e.posted_at::text
          from ledger.journal_entries e
          left join ledger.journal_entries r on r.org_id = e.org_id and r.id = e.reverses_entry_id
          left join core."user" u on u.id = e.posted_by
         where e.org_id = ${ctx.orgId}::uuid ${from} ${to} ${source} ${account}
         order by e.entry_date desc, e.posted_at desc limit ${Math.min(Math.max(filter.limit ?? 200, 1), 1000)}`,
  );
  return result.rows.map((row) => {
    const hidden = !payables && isPayable(row.source_type);
    return {
      id: row.id,
      number: row.number,
      entryDate: row.entry_date,
      sourceType: row.source_type,
      sourceId: hidden || (!payables && row.source_type === 'opening') ? null : row.source_id,
      sourceLabel: hidden ? null : row.source_label,
      memo: hidden ? null : row.memo,
      totalCents: row.total,
      reversesNumber: row.reverses,
      postedBy: row.posted_by,
      postedAt: row.posted_at,
    };
  });
});

export interface JournalEntryDetail extends JournalListRow {
  readonly reversesId: string | null;
  readonly reversedBy: readonly { readonly id: string; readonly number: string }[];
  readonly autoReverseOn: string | null;
  readonly lines: readonly {
    readonly lineNo: number;
    readonly accountId: string;
    readonly accountNumber: string;
    readonly accountName: string;
    readonly debitCents: string;
    readonly creditCents: string;
    readonly customerName: string | null;
    readonly invoiceNumber: string | null;
    readonly taxRateName: string | null;
    readonly memo: string | null;
  }[];
}

/** One entry by number (`JE-42`) or id, or null. */
export const getJournalEntry = scoped(async function getJournalEntry(
  ctx: DomainContext,
  ref: string,
): Promise<JournalEntryDetail | null> {
  await requireRight(ctx, 'money:read');
  const trimmed = ref.trim();
  if (trimmed === '' || trimmed.length > 80) return null;
  const where = isUuid(trimmed) ? sql`e.id = ${trimmed}::uuid` : sql`lower(e.number) = lower(${trimmed})`;
  const head = await db.execute<{
    id: string;
    number: string;
    entry_date: string;
    source_type: JournalSourceType;
    source_id: string | null;
    source_label: string | null;
    memo: string | null;
    reverses: string | null;
    reverses_id: string | null;
    posted_by: string | null;
    posted_at: string;
    auto_reverse_on: string | null;
  }>(
    sql`select e.id, e.number, e.entry_date::text, e.source_type, e.source_id, ${SOURCE_LABEL} as source_label, e.memo, r.number as reverses, e.reverses_entry_id as reverses_id,
               u.name as posted_by, e.posted_at::text, e.auto_reverse_on::text
          from ledger.journal_entries e
          left join ledger.journal_entries r on r.org_id = e.org_id and r.id = e.reverses_entry_id
          left join core."user" u on u.id = e.posted_by
         where e.org_id = ${ctx.orgId}::uuid and ${where} limit 1`,
  );
  const row = head.rows[0];
  if (!row) return null;
  const payables = await seesPayables(ctx);
  const hidden = !payables && isPayable(row.source_type);
  const [lines, reversedBy] = await Promise.all([
    db.execute<{
      line_no: number;
      account_id: string;
      number: string;
      name: string;
      debit: string;
      credit: string;
      customer_name: string | null;
      invoice_number: string | null;
      tax_rate_name: string | null;
      memo: string | null;
      for_vendor: boolean;
    }>(
      sql`select l.line_no, l.account_id, a.number, a.name, l.debit_cents::text as debit, l.credit_cents::text as credit, c.name as customer_name,
                 i.number as invoice_number, t.name as tax_rate_name, l.memo, l.vendor_id is not null as for_vendor
            from ledger.journal_lines l
            join ledger.accounts a on a.org_id = l.org_id and a.id = l.account_id
            left join core.customers c on c.id = l.customer_id
            left join ledger.invoices i on i.org_id = l.org_id and i.id = l.invoice_id
            left join ledger.tax_rates t on t.org_id = l.org_id and t.id = l.tax_rate_id
           where l.org_id = ${ctx.orgId}::uuid and l.entry_id = ${row.id}::uuid order by l.line_no`,
    ),
    db.execute<{ id: string; number: string }>(
      sql`select id, number from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and reverses_entry_id = ${row.id}::uuid order by posted_at`,
    ),
  ]);
  const total = lines.rows.reduce((sum, line) => sum + BigInt(line.debit), BigInt(0));
  return {
    id: row.id,
    number: row.number,
    entryDate: row.entry_date,
    sourceType: row.source_type,
    sourceId: hidden || (!payables && row.source_type === 'opening') ? null : row.source_id,
    sourceLabel: hidden ? null : row.source_label,
    memo: hidden ? null : row.memo,
    totalCents: total.toString(),
    reversesNumber: row.reverses,
    reversesId: row.reverses_id,
    reversedBy: reversedBy.rows,
    autoReverseOn: row.auto_reverse_on,
    postedBy: row.posted_by,
    postedAt: row.posted_at,
    lines: lines.rows.map((line) => ({
      lineNo: line.line_no,
      accountId: line.account_id,
      accountNumber: line.number,
      accountName: line.name,
      debitCents: line.debit,
      creditCents: line.credit,
      customerName: line.customer_name,
      invoiceNumber: line.invoice_number,
      taxRateName: line.tax_rate_name,
      memo: hidden || (!payables && line.for_vendor) ? null : line.memo,
    })),
  };
});

export interface ManualLineInput {
  readonly accountId: string;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
  readonly memo: string | null;
}

/** A manual entry, as typed and balanced (4.4). Returns its number. */
export const postManualEntry = scoped(async function postManualEntry(
  ctx: DomainContext,
  input: { readonly date: string; readonly memo: string | null; readonly lines: readonly ManualLineInput[] },
): Promise<string> {
  await requireRight(ctx, 'journal:post');
  if (!isIsoDate(input.date)) throw invalid('Give the entry date.', { date: 'Not a date.' });
  const memo = textOrNull(input.memo);
  if (!memo) throw invalid('Say what the entry is for.', { memo: 'Needed.' });
  const lines = input.lines.filter((line) => line.debitCents !== BigInt(0) || line.creditCents !== BigInt(0));
  for (const line of lines) if (!isUuid(line.accountId)) throw invalid('Pick an account on every line.');
  try {
    return await db.transaction(
      async (tx) => (await postManualEntryInTx(tx, ctx, { date: input.date, memo, lines })).number,
    );
  } catch (error) {
    throw asDomainError(error);
  }
});

/** A manual entry inside the caller's transaction (bank matching makes one from a bank line). The caller checks the right and the lines. */
export const postManualEntryInTx = scoped(async function postManualEntryInTx(
  tx: Transaction,
  ctx: DomainContext,
  input: { readonly date: string; readonly memo: string; readonly lines: readonly ManualLineInput[] },
): Promise<{ readonly id: string; readonly number: string }> {
  await assertMonthOpen(tx, ctx, input.date);
  const activityId = await logActivity(tx, ctx, {
    verb: 'journal.posted',
    entityType: 'journal_entry',
    after: { date: input.date, memo: input.memo, lines: input.lines.length },
  });
  const draft = manualEntry({
    date: input.date,
    memo: input.memo,
    lines: input.lines.map((line) => ({
      account: { id: line.accountId },
      debitCents: line.debitCents,
      creditCents: line.creditCents,
      memo: textOrNull(line.memo),
    })),
  });
  const posted = await postEntry(tx, ctx, draft, { activityId });
  return { id: posted.entryId, number: posted.number };
}, 1);

/** Reverses a manual entry on a date the person picks. Document entries are reversed through their document. */
export const reverseManualEntry = scoped(async function reverseManualEntry(
  ctx: DomainContext,
  entryId: string,
  date: string,
): Promise<string> {
  await requireRight(ctx, 'journal:post');
  if (!isIsoDate(date)) throw invalid('Give the date of the reversing entry.', { date: 'Not a date.' });
  const entry = await getJournalEntry(ctx, entryId);
  if (!entry) throw notFound('That entry');
  if (entry.sourceType !== 'manual')
    throw conflict('This entry belongs to a document. Change or void the document instead.');
  if (entry.reversesId) throw conflict('This entry is itself a reversing entry.');
  if (entry.reversedBy.length > 0)
    throw conflict(`This entry is already reversed by ${entry.reversedBy[0]!.number}.`);
  try {
    return await db.transaction(async (tx) => {
      // Lock the original, then look again: two people pressing Reverse at once make one reversal.
      await tx.execute(
        sql`select 1 from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and id = ${entry.id}::uuid for update`,
      );
      const done = await tx.execute<{ number: string }>(
        sql`select number from ledger.journal_entries where org_id = ${ctx.orgId}::uuid and reverses_entry_id = ${entry.id}::uuid limit 1`,
      );
      if (done.rows[0]) throw conflict(`This entry is already reversed by ${done.rows[0].number}.`);
      await assertMonthOpen(tx, ctx, date);
      const activityId = await logActivity(tx, ctx, {
        verb: 'journal.reversed',
        entityType: 'journal_entry',
        entityId: entry.id,
        after: { date },
      });
      return (await reverseEntry(tx, ctx, entry.id, { activityId, date })).number;
    });
  } catch (error) {
    throw asDomainError(error);
  }
});
