import 'server-only';
import Link from 'next/link';
import { Plus, Repeat } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { takeInWmsBills, wmsBillSchema } from '@/server/domain/wms-bills';
import { orgLedgerAccess } from '@/server/entitlements';
import { pulseJobsAvailable } from '@/server/domain/pulse-jobs';
import { projectsAvailable } from '@/server/domain/projects-tasks';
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
import { INVOICE_TABS, listInvoices, type InvoiceTab } from '@/server/domain/invoice-reads';
import { isUuid } from '@/server/domain/_shared';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { InvoiceStatusBadge, SourceChip, dueWords } from './status';

const TAB_LABELS: Readonly<Record<InvoiceTab, string>> = {
  open: 'Open',
  drafts: 'Drafts',
  paid: 'Paid',
  'credit-notes': 'Credit notes',
  all: 'All',
};

const EMPTY: Readonly<Record<InvoiceTab, { title: string; text: string }>> = {
  open: {
    title: 'Nothing open',
    text: 'Sent invoices that are not paid yet show here, the overdue ones first.',
  },
  drafts: {
    title: 'No drafts',
    text: 'A draft has no number and counts for nothing until you send it. Recurring invoices make their drafts here too.',
  },
  paid: {
    title: 'Nothing paid yet',
    text: 'Invoices that are paid in full, credited or written off show here.',
  },
  'credit-notes': {
    title: 'No credit notes',
    text: 'A credit note takes money off what a customer owes. Use Credit a line on a sent invoice to make one.',
  },
  all: { title: 'No invoices yet', text: 'Make your first invoice. It gets its number when you send it.' },
};

function hrefFor(tab: InvoiceTab, q: string): string {
  const params = new URLSearchParams();
  if (tab !== 'open') params.set('tab', tab);
  if (q) params.set('q', q);
  const text = params.toString();
  return text ? `/invoices?${text}` : '/invoices';
}

/** `/invoices` (SPEC 6): Open, Drafts, Paid, Credit notes, All, with search in the address. */
export async function InvoicesPage({
  tab: rawTab,
  q: rawQ,
  customer,
}: {
  readonly tab?: string;
  readonly q?: string;
  readonly customer?: string;
}) {
  const page = await ledgerPage('/invoices', 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Invoices" role={page.access.role} />;
  const tab: InvoiceTab = (INVOICE_TABS as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as InvoiceTab)
    : 'open';
  const q = rawQ?.trim().slice(0, 80) ?? '';
  const canWrite = page.can('invoice:write');
  // Bills WMS sent are drafted before the list is read, so a sent bill shows here at once. View
  // only changes nothing (takeInWmsBills checks the plan too).
  if (canWrite && (await orgLedgerAccess(page.context.org)) === 'full')
    await takeInWmsBills(page.ctx).catch((error: unknown) =>
      console.error('[ledger] WMS bills take in failed', error instanceof Error ? error.message : error),
    );
  const [hasWms, hasPulse, hasPrograms] = canWrite
    ? await Promise.all([
        wmsBillSchema(page.ctx).then(
          (schema) => schema !== null,
          () => false,
        ),
        pulseJobsAvailable(page.ctx),
        projectsAvailable(page.ctx),
      ])
    : [false, false, false];
  const { rows, counts } = await listInvoices(page.ctx, {
    tab,
    q,
    customerId: customer && isUuid(customer) ? customer : null,
  });
  const actions = canWrite ? (
    <div className="flex flex-wrap gap-2">
      <ButtonLink
        href={routes.recurring()}
        variant="secondary"
        icon={<Repeat aria-hidden className="size-4" />}
      >
        Recurring
      </ButtonLink>
      <ButtonLink href={routes.estimates()} variant="secondary" testId="open-estimates">
        Estimates
      </ButtonLink>
      {hasWms ? (
        <ButtonLink href={`${routes.newInvoice()}?from=wms`} variant="secondary">
          From WMS
        </ButtonLink>
      ) : null}
      {hasPulse ? (
        <ButtonLink href={`${routes.newInvoice()}?from=pulse`} variant="secondary">
          From Pulse
        </ButtonLink>
      ) : null}
      {hasPrograms ? (
        <ButtonLink href={`${routes.newInvoice()}?from=program`} variant="secondary" testId="from-program">
          From program
        </ButtonLink>
      ) : null}
      <ButtonLink href={`${routes.newInvoice()}?kind=credit_note`} variant="secondary">
        New credit note
      </ButtonLink>
      <ButtonLink
        href={routes.newInvoice()}
        icon={<Plus aria-hidden className="size-4" />}
        testId="new-invoice"
      >
        New invoice
      </ButtonLink>
    </div>
  ) : null;
  const tabs = (
    <nav aria-label="Views" className="flex gap-1 overflow-x-auto px-6">
      {INVOICE_TABS.map((id) => (
        <Link
          key={id}
          href={hrefFor(id, q)}
          aria-current={id === tab ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
          data-testid={`tab-${id}`}
        >
          {TAB_LABELS[id]} <span className="text-fg-muted tabular-nums">{counts[id]}</span>
        </Link>
      ))}
    </nav>
  );
  return (
    <Page
      title="Invoices"
      subtitle="What you send customers. An invoice gets its number and counts as money owed to you when you send it."
      actions={actions}
      tabs={tabs}
    >
      <form action="/invoices" method="get" className="mb-4 flex flex-wrap items-center gap-2" role="search">
        {tab !== 'open' ? <input type="hidden" name="tab" value={tab} /> : null}
        <label htmlFor="invoice-search" className="sr-only">
          Search invoices
        </label>
        <input
          id="invoice-search"
          name="q"
          defaultValue={q}
          placeholder="Number, customer or PO"
          className="h-8 w-72 max-w-full rounded-md border border-border-input bg-panel px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-focus"
        />
        <button
          type="submit"
          className="h-8 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        >
          Search
        </button>
        {q ? (
          <Link href={hrefFor(tab, '')} className="text-sm text-fg-secondary hover:underline">
            Clear
          </Link>
        ) : null}
      </form>
      {rows.length === 0 ? (
        <EmptyState
          title={q ? 'Nothing matches' : EMPTY[tab].title}
          description={q ? 'Try a number, a customer name or a PO number.' : EMPTY[tab].text}
          illustration="board"
          actions={
            canWrite && !q ? <ButtonLink href={routes.newInvoice()}>New invoice</ButtonLink> : undefined
          }
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Invoices" data-testid="invoices-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Number</TableHeaderCell>
                <TableHeaderCell>Customer</TableHeaderCell>
                <TableHeaderCell>Date</TableHeaderCell>
                <TableHeaderCell>Due</TableHeaderCell>
                <TableHeaderCell numeric>Total</TableHeaderCell>
                <TableHeaderCell numeric>Balance</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-testid="invoice-row">
                  <TableCell>
                    <Link
                      href={routes.invoice(row.number ?? row.id)}
                      className="font-medium text-fg tabular-nums hover:underline"
                    >
                      {row.number ?? (row.kind === 'invoice' ? 'Draft invoice' : 'Draft credit note')}
                    </Link>
                    {row.kind === 'credit_note' && row.number ? (
                      <span className="ml-2 text-xs text-fg-muted">Credit note</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <span className="mr-2">{row.customerName}</span>
                    <SourceChip source={row.source} />
                  </TableCell>
                  <TableCell className="tabular-nums">{formatIsoDate(row.issueDate)}</TableCell>
                  <TableCell className="tabular-nums">
                    {row.kind === 'invoice' ? formatIsoDate(row.dueDate) : ''}
                    {row.daysPastDue !== null ? (
                      <span
                        className={
                          row.overdue ? 'block text-xs text-warning-text' : 'block text-xs text-fg-muted'
                        }
                      >
                        {dueWords(row.daysPastDue)}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                  <TableCell numeric>{row.status === 'draft' ? '' : formatCents(row.balanceCents)}</TableCell>
                  <TableCell>
                    <InvoiceStatusBadge status={row.status} overdue={row.overdue} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}
