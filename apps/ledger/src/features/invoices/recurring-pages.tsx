import 'server-only';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  Badge,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { invoiceEditorLists } from '@/server/domain/invoice-reads';
import { orgToday } from '@/server/domain/invoices';
import { getRecurring, listRecurring } from '@/server/domain/recurring';
import { ledgerPage } from '@/server/page';
import { cadenceWords } from '@/lib/calc/recurring';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { RecurringEditor, RunRecurringButton, type RecurringInitial } from './recurring-editor';
import { InvoiceStatusBadge } from './status';
import type { InvoiceStatus } from '@/lib/ledger-enums';

/** `/invoices/recurring` (SPEC 6): templates with their next run date. */
export async function RecurringListPage() {
  const page = await ledgerPage('/invoices/recurring', 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Recurring invoices" role={page.access.role} />;
  const rows = await listRecurring(page.ctx);
  const canWrite = page.can('invoice:write');
  return (
    <Page
      title="Recurring invoices"
      subtitle="Each one runs on its date, like a monthly storage minimum. It makes a draft for you to check, or sends itself if you chose that."
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={routes.invoices()} variant="secondary">
            All invoices
          </ButtonLink>
          {canWrite ? <RunRecurringButton /> : null}
          {canWrite ? (
            <ButtonLink
              href="/invoices/recurring/new"
              icon={<Plus aria-hidden className="size-4" />}
              testId="new-recurring"
            >
              New recurring invoice
            </ButtonLink>
          ) : null}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No recurring invoices yet"
          description="A recurring invoice runs on each date you pick. It makes a draft for you to check, or sends itself."
          illustration="board"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Recurring invoices" data-testid="recurring-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Name</TableHeaderCell>
                <TableHeaderCell>Customer</TableHeaderCell>
                <TableHeaderCell>How often</TableHeaderCell>
                <TableHeaderCell>Next run</TableHeaderCell>
                <TableHeaderCell>Sends on its own</TableHeaderCell>
                <TableHeaderCell numeric>Each time</TableHeaderCell>
                <TableHeaderCell numeric>Made so far</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-testid="recurring-row">
                  <TableCell>
                    <Link
                      href={`/invoices/recurring/${row.id}`}
                      className="font-medium text-fg hover:underline"
                    >
                      {row.name}
                    </Link>
                    {!row.active ? <Badge className="ml-2">Paused</Badge> : null}
                  </TableCell>
                  <TableCell>{row.customerName}</TableCell>
                  <TableCell>{cadenceWords(row)}</TableCell>
                  <TableCell className="tabular-nums">
                    {row.endDate && row.nextRunDate > row.endDate ? 'Ended' : formatIsoDate(row.nextRunDate)}
                  </TableCell>
                  <TableCell data-testid="recurring-send-cell">
                    {row.sendMode === 'send' ? (
                      <Badge tone="info">Yes</Badge>
                    ) : (
                      <span className="text-fg-secondary">No, makes a draft</span>
                    )}
                    {row.lastSendError ? (
                      <span
                        className="mt-1 block text-xs text-danger-text"
                        data-testid="recurring-send-error"
                      >
                        Last one did not send: {row.lastSendError.message}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                  <TableCell numeric>{row.draftsMade}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/** `/invoices/recurring/[id]` and `/invoices/recurring/new`: the template editor and the drafts it made. */
export async function RecurringPage({ id }: { readonly id: string }) {
  const page = await ledgerPage(`/invoices/recurring/${id}`, 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Recurring invoice" role={page.access.role} />;
  const isNew = id === 'new';
  if (isNew && !page.can('invoice:write'))
    return <PageBlocked title="Recurring invoice" role={page.access.role} />;
  const [lists, today, template] = await Promise.all([
    invoiceEditorLists(page.ctx),
    orgToday(page.ctx),
    isNew ? Promise.resolve(null) : getRecurring(page.ctx, id),
  ]);
  if (!isNew && !template) notFound();
  const initial: RecurringInitial = template
    ? {
        id: template.id,
        version: template.version,
        name: template.name,
        customerId: template.customerId,
        cadence: template.cadence,
        weekday: template.weekday,
        dayOfMonth: template.dayOfMonth,
        lastDay: template.lastDay,
        monthOfQuarter: template.monthOfQuarter,
        startDate: template.nextRunDate,
        endDate: template.endDate,
        termsId: template.termsId,
        memo: template.memo ?? '',
        active: template.active,
        lines: template.lines.map((line) => ({
          itemId: line.itemId,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          accountId: line.accountId,
          taxRateId: line.taxRateId,
        })),
        sendMode: template.sendMode,
        emailSubject: template.emailSubject ?? '',
        emailMessage: template.emailMessage ?? '',
      }
    : {
        id: null,
        version: null,
        name: '',
        customerId: null,
        cadence: 'monthly',
        weekday: 1,
        dayOfMonth: 1,
        lastDay: false,
        monthOfQuarter: 1,
        startDate: today,
        endDate: null,
        termsId: null,
        memo: '',
        active: true,
        lines: [],
        sendMode: 'draft',
        emailSubject: '',
        emailMessage: '',
      };
  return (
    <Page
      title={template ? template.name : 'New recurring invoice'}
      subtitle={
        template
          ? `${cadenceWords(template)}. ${template.sendMode === 'send' ? 'Next sends' : 'Next draft'} on ${formatIsoDate(template.nextRunDate)}.${template.active ? '' : ' Paused.'}`
          : 'Pick who it is for, how often it runs and what is on it.'
      }
    >
      {page.can('invoice:write') ? (
        <RecurringEditor initial={initial} lists={lists} />
      ) : (
        <p className="text-sm text-fg-secondary">
          Only people who write invoices can change a recurring invoice.
        </p>
      )}
      {template?.lastSendError ? (
        <p
          role="alert"
          className="mt-4 rounded-md border border-danger bg-danger-subtle px-3 py-2 text-sm text-danger-text"
          data-testid="recurring-last-error"
        >
          The last run could not send on its own: {template.lastSendError.message} It waits in Drafts
          {template.lastSendError.invoiceId ? (
            <>
              {' '}
              (
              <Link href={routes.invoice(template.lastSendError.invoiceId)} className="underline">
                open it
              </Link>
              )
            </>
          ) : null}
          .
        </p>
      ) : null}
      {template ? (
        <Panel title="Invoices it made" className="mt-4">
          {template.drafts.length === 0 ? (
            <p className="text-sm text-fg-secondary">
              None yet. The first draft is made on {formatIsoDate(template.nextRunDate)}.
            </p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm" data-testid="recurring-drafts">
              {template.drafts.map((draft) => (
                <li key={draft.id} className="flex flex-wrap items-center justify-between gap-3">
                  <Link href={routes.invoice(draft.number ?? draft.id)} className="underline">
                    {draft.number ?? 'Draft invoice'} for {formatIsoDate(draft.issueDate)}
                  </Link>
                  <span className="flex items-center gap-2 tabular-nums">
                    {formatCents(draft.totalCents)}{' '}
                    <InvoiceStatusBadge status={draft.status as InvoiceStatus} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : null}
    </Page>
  );
}
