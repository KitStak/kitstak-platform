import 'server-only';
import { ClosedMonthBanner } from '@/features/close/closed-month-banner';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { Fact } from '@/features/setup/parts';
import { getJournalEntry, listJournal } from '@/server/domain/journal';
import { listAccounts } from '@/server/domain/setup-reads';
import { orgToday } from '@/server/domain/invoices';
import { ledgerPage } from '@/server/page';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import type { JournalSourceType } from '@/lib/ledger-enums';
import { ManualEntryForm, ReverseEntryButton } from './manual-entry-form';

export const SOURCE_WORDS: Readonly<Record<JournalSourceType, string>> = {
  invoice: 'Invoice',
  credit_note: 'Credit note',
  payment: 'Payment',
  refund: 'Refund',
  application: 'Credit applied',
  write_off: 'Write off',
  deposit: 'Deposit',
  bill: 'Bill',
  vendor_credit: 'Vendor credit',
  bill_payment: 'Bill payment',
  expense: 'Expense',
  reimbursement: 'Reimbursement',
  reimbursement_payment: 'Reimbursement paid',
  transfer: 'Transfer',
  accrual: 'Accrual',
  accrual_reversal: 'Accrual reversed',
  manual: 'Manual entry',
  opening: 'Opening balance',
  payroll: 'Payroll',
};

function sourceHref(type: JournalSourceType, id: string | null, label: string | null): string | null {
  if (!id) return null;
  if (type === 'invoice' || type === 'credit_note') return routes.invoice(label ?? id);
  if (type === 'bill' || type === 'vendor_credit') return `/bills/${encodeURIComponent(label ?? id)}`;
  if (type === 'expense' || type === 'reimbursement') return routes.expense(label ?? id);
  if (type === 'reimbursement_payment') return routes.payExpenses();
  return null;
}

/** `/journal` (SPEC 6): every entry, newest first, with its source and who posted it. */
export async function JournalPage({
  from,
  to,
  account,
}: {
  readonly from?: string;
  readonly to?: string;
  readonly account?: string;
}) {
  const page = await ledgerPage('/journal', 'journal');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Journal" role={page.access.role} />;
  const rows = await listJournal(page.ctx, {
    from: from && isIsoDate(from) ? from : null,
    to: to && isIsoDate(to) ? to : null,
    accountId: account ?? null,
  });
  return (
    <Page
      title="Journal"
      subtitle="Every entry behind every number. What goes in equals what goes out, to the cent. A mistake is fixed by a reversing entry, never an edit."
      actions={
        page.can('journal:post') ? (
          <ButtonLink
            href={routes.newJournal()}
            icon={<Plus aria-hidden className="size-4" />}
            testId="new-entry"
          >
            New entry
          </ButtonLink>
        ) : null
      }
    >
      <form action="/journal" method="get" className="mb-4 flex flex-wrap items-end gap-2 text-sm">
        <label className="flex flex-col gap-1 text-xs text-fg-secondary">
          From (YYYY-MM-DD)
          <input
            name="from"
            defaultValue={from ?? ''}
            inputMode="numeric"
            className="h-8 w-36 rounded-md border border-border-input bg-panel px-2 text-sm text-fg"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-secondary">
          To (YYYY-MM-DD)
          <input
            name="to"
            defaultValue={to ?? ''}
            inputMode="numeric"
            className="h-8 w-36 rounded-md border border-border-input bg-panel px-2 text-sm text-fg"
          />
        </label>
        {account ? <input type="hidden" name="account" value={account} /> : null}
        <button
          type="submit"
          className="h-8 rounded-md border border-border-input bg-panel px-3 font-medium text-fg hover:bg-hover"
        >
          Show
        </button>
      </form>
      {rows.length === 0 ? (
        <EmptyState
          title="No entries yet"
          description="Entries appear here as invoices are sent and bills approved, and when you post one by hand."
          illustration="board"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Journal entries" data-testid="journal-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Entry</TableHeaderCell>
                <TableHeaderCell>Date</TableHeaderCell>
                <TableHeaderCell>From</TableHeaderCell>
                <TableHeaderCell>Memo</TableHeaderCell>
                <TableHeaderCell numeric>Amount</TableHeaderCell>
                <TableHeaderCell>Posted by</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => {
                const href = sourceHref(row.sourceType, row.sourceId, row.sourceLabel);
                return (
                  <TableRow key={row.id} data-testid="journal-row">
                    <TableCell>
                      <Link
                        href={`/journal/${row.number}`}
                        className="font-medium text-fg tabular-nums hover:underline"
                      >
                        {row.number}
                      </Link>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatIsoDate(row.entryDate)}</TableCell>
                    <TableCell>
                      {SOURCE_WORDS[row.sourceType]}
                      {row.sourceLabel ? ' ' : ''}
                      {href && row.sourceLabel ? (
                        <Link href={href} className="underline">
                          {row.sourceLabel}
                        </Link>
                      ) : null}
                      {row.reversesNumber ? (
                        <span className="block text-xs text-fg-muted">Reverses {row.reversesNumber}</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-w-80 truncate text-fg-secondary">{row.memo}</TableCell>
                    <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                    <TableCell className="text-fg-secondary">{row.postedBy ?? 'Ledger'}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/** `/journal/[number]`: one entry with its debit and credit lines. */
export async function JournalEntryPage({ refValue }: { readonly refValue: string }) {
  const page = await ledgerPage(`/journal/${refValue}`, 'journal');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Entry" role={page.access.role} />;
  const entry = await getJournalEntry(page.ctx, refValue);
  if (!entry) notFound();
  const href = sourceHref(entry.sourceType, entry.sourceId, entry.sourceLabel);
  const canReverse =
    page.can('journal:post') &&
    entry.sourceType === 'manual' &&
    !entry.reversesId &&
    entry.reversedBy.length === 0;
  return (
    <Page
      title={`Entry ${entry.number}`}
      subtitle={`${SOURCE_WORDS[entry.sourceType]}${entry.sourceLabel ? ` ${entry.sourceLabel}` : ''}, ${formatIsoDate(entry.entryDate)}`}
      actions={
        <div className="flex gap-2">
          <ButtonLink href={routes.journal()} variant="secondary">
            Journal
          </ButtonLink>
          {canReverse ? (
            <ReverseEntryButton id={entry.id} number={entry.number} today={await orgToday(page.ctx)} />
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-4" data-testid="journal-entry">
        <ClosedMonthBanner
          ctx={page.ctx}
          date={entry.entryDate}
          instead="To fix it, post a new entry dated in an open month."
        />
        <Panel>
          <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <Fact label="Date" value={formatIsoDate(entry.entryDate)} />
            <Fact label="Amount" value={formatCents(entry.totalCents)} />
            <Fact label="Posted by" value={entry.postedBy ?? 'Ledger'} />
            <Fact label="Memo" value={entry.memo} />
            {entry.reversesNumber ? <Fact label="Reverses" value={entry.reversesNumber} /> : null}
            {entry.reversedBy.length > 0 ? (
              <Fact label="Reversed by" value={entry.reversedBy.map((row) => row.number).join(', ')} />
            ) : null}
          </dl>
          {href ? (
            <p className="mt-3 text-sm">
              <Link href={href} className="underline">
                Open {entry.sourceLabel}
              </Link>
            </p>
          ) : null}
        </Panel>
        <Panel bodyClassName="p-0">
          <Table aria-label="Entry lines">
            <TableHead>
              <tr>
                <TableHeaderCell>Account</TableHeaderCell>
                <TableHeaderCell>For</TableHeaderCell>
                <TableHeaderCell numeric>Debit</TableHeaderCell>
                <TableHeaderCell numeric>Credit</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {entry.lines.map((line) => (
                <TableRow key={line.lineNo} data-testid="entry-line">
                  <TableCell>
                    <span className="tabular-nums">{line.accountNumber}</span> {line.accountName}
                  </TableCell>
                  <TableCell className="text-fg-secondary">
                    {[line.customerName, line.invoiceNumber, line.taxRateName, line.memo]
                      .filter(Boolean)
                      .join(', ')}
                  </TableCell>
                  <TableCell numeric>{line.debitCents === '0' ? '' : formatCents(line.debitCents)}</TableCell>
                  <TableCell numeric>
                    {line.creditCents === '0' ? '' : formatCents(line.creditCents)}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow>
                <TableCell className="font-semibold">Total</TableCell>
                <TableCell />
                <TableCell numeric className="font-semibold">
                  {formatCents(entry.totalCents)}
                </TableCell>
                <TableCell numeric className="font-semibold">
                  {formatCents(entry.totalCents)}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Panel>
      </div>
    </Page>
  );
}

/** `/journal/new` (`journal:post`): a manual entry, balanced to the cent before it posts. */
export async function NewJournalEntryPage() {
  const page = await ledgerPage('/journal/new', 'journal');
  if (page.locked) return null;
  if (page.blocked || !page.can('journal:post'))
    return <PageBlocked title="New entry" role={page.access.role} />;
  const [accounts, today] = await Promise.all([listAccounts(page.ctx), orgToday(page.ctx)]);
  return (
    <Page
      title="New entry"
      subtitle="Type each line as a debit or a credit. The entry posts only when they are equal."
      width="narrow"
    >
      <ManualEntryForm
        accounts={accounts
          .filter((account) => !account.archivedAt)
          .map((account) => ({ value: account.id, label: `${account.number} ${account.name}` }))}
        today={today}
      />
    </Page>
  );
}
