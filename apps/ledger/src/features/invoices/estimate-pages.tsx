import { pricingPending } from '@/server/domain/quote-delivery';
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
  type BadgeTone,
} from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { Fact } from '@/features/setup/parts';
import { invoiceEditorLists } from '@/server/domain/invoice-reads';
import { listEstimateFiles } from '@/server/domain/attachments';
import { orgToday } from '@/server/domain/invoices';
import {
  ESTIMATE_TABS,
  getEstimateDetail,
  listEstimates,
  type EstimateTab,
} from '@/server/domain/estimate-reads';
import { ledgerPage } from '@/server/page';
import { isUuid } from '@/server/domain/_shared';
import { ESTIMATE_STATUS_WORDS, type EstimateShownStatus } from '@/lib/calc/estimate-status';
import { priceText, quantityText } from '@/lib/calc/invoice-math';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { EstimateEditor, type EstimateInitial } from './estimate-editor';
import { EstimateActions } from './estimate-actions';
import { InvoiceFiles } from './invoice-files';

const TONES: Readonly<Record<EstimateShownStatus, BadgeTone>> = {
  draft: 'neutral',
  sent: 'info',
  accepted: 'success',
  declined: 'danger',
  expired: 'warning',
  invoiced: 'success',
};
const TAB_WORDS: Readonly<Record<EstimateTab, string>> = {
  open: 'Waiting for an answer',
  draft: 'Drafts',
  accepted: 'Accepted',
  closed: 'Closed',
  all: 'All',
};

const VERB_WORDS: Readonly<Record<string, string>> = {
  'estimate.created': 'Draft made',
  'estimate.edited': 'Changed',
  'estimate.sent': 'Sent',
  'estimate.resent': 'Sent again',
  'estimate.viewed': 'Viewed by the customer',
  'estimate.quote_approved': 'CRM quote approved',
  'estimate.accepted': 'Accepted',
  'estimate.declined': 'Turned down',
  'estimate.invoiced': 'Turned into an invoice',
};

export function EstimateStatusBadge({ status }: { readonly status: EstimateShownStatus }) {
  return <Badge tone={TONES[status]}>{ESTIMATE_STATUS_WORDS[status]}</Badge>;
}

/** `/invoices/estimates`: estimates by status, with what each became. */
export async function EstimateListPage({ tab: rawTab }: { readonly tab?: string }) {
  const page = await ledgerPage('/invoices/estimates', 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Estimates" role={page.access.role} />;
  const tab: EstimateTab = (ESTIMATE_TABS as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as EstimateTab)
    : 'all';
  const { rows, counts } = await listEstimates(page.ctx, tab);
  const canWrite = page.can('invoice:write');
  const tabs = (
    <nav aria-label="Views" className="flex gap-1 overflow-x-auto px-4 sm:px-6">
      {ESTIMATE_TABS.map((id) => (
        <Link
          key={id}
          href={id === 'all' ? routes.estimates() : routes.estimates(id)}
          aria-current={id === tab ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
          data-testid={`estimate-tab-${id}`}
        >
          {TAB_WORDS[id]} <span className="text-fg-muted tabular-nums">{counts[id]}</span>
        </Link>
      ))}
    </nav>
  );
  return (
    <Page
      title="Estimates"
      subtitle="A price you send before the work. The customer accepts it from the link, then you turn it into an invoice. An estimate puts nothing in the books."
      tabs={tabs}
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={routes.invoices()} variant="secondary">
            All invoices
          </ButtonLink>
          {canWrite ? (
            <ButtonLink
              href={routes.newEstimate()}
              icon={<Plus aria-hidden className="size-4" />}
              testId="new-estimate"
            >
              New estimate
            </ButtonLink>
          ) : null}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title={tab === 'all' ? 'No estimates yet' : `No estimates in ${TAB_WORDS[tab]}`}
          description="Send a customer a price for a job. They can accept it from the email, and one click turns it into an invoice."
          illustration="board"
          actions={canWrite ? <ButtonLink href={routes.newEstimate()}>New estimate</ButtonLink> : undefined}
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Estimates" data-testid="estimate-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Number</TableHeaderCell>
                <TableHeaderCell>Customer</TableHeaderCell>
                <TableHeaderCell>Date</TableHeaderCell>
                <TableHeaderCell>Good until</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell numeric>Total</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-testid="estimate-row">
                  <TableCell>
                    <Link
                      href={routes.estimate(row.number ?? row.id)}
                      className="font-medium text-fg hover:underline"
                    >
                      {row.number ?? 'Draft'}
                    </Link>
                  </TableCell>
                  <TableCell>{row.customerName}</TableCell>
                  <TableCell className="tabular-nums">{formatIsoDate(row.issueDate)}</TableCell>
                  <TableCell className="tabular-nums">
                    {row.expiresOn ? formatIsoDate(row.expiresOn) : 'No end'}
                  </TableCell>
                  <TableCell>
                    <EstimateStatusBadge status={row.status} />
                    {row.invoiceId ? (
                      <Link
                        href={routes.invoice(row.invoiceNumber ?? row.invoiceId)}
                        className="ml-2 text-xs underline"
                      >
                        {row.invoiceNumber ?? 'Draft invoice'}
                      </Link>
                    ) : null}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/** `/invoices/estimates/new` (`?customer=` to start with one). */
export async function NewEstimatePage({ customer }: { readonly customer?: string }) {
  const page = await ledgerPage('/invoices/estimates/new', 'invoices');
  if (page.locked) return null;
  if (page.blocked || !page.can('invoice:write'))
    return <PageBlocked title="New estimate" role={page.access.role} />;
  const [lists, today] = await Promise.all([invoiceEditorLists(page.ctx), orgToday(page.ctx)]);
  if (lists.customers.length === 0) {
    return (
      <Page title="New estimate">
        <EmptyState
          title="Add a customer first"
          description="An estimate is for a customer. Add one, then come back."
          illustration="workspace"
          actions={<ButtonLink href={routes.customers()}>Open Customers</ButtonLink>}
        />
      </Page>
    );
  }
  const initial: EstimateInitial = {
    id: null,
    version: null,
    status: 'draft',
    number: null,
    customerId:
      customer && isUuid(customer) && lists.customers.some((row) => row.id === customer) ? customer : null,
    issueDate: today,
    expiresOn: null,
    poNumber: '',
    memo: '',
    internalNote: '',
    lines: [],
    discount: null,
    files: [],
    emailed: false,
  };
  return (
    <Page
      title="New estimate"
      subtitle="Pick a customer and add lines. Send it, and the customer can accept it from the email."
    >
      <EstimateEditor initial={initial} lists={lists} today={today} />
    </Page>
  );
}

function when(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

/** `/invoices/estimates/[ref]`: a draft or sent estimate opens in the editor; an answered one reads only. */
export async function EstimatePage({ reference }: { readonly reference: string }) {
  const page = await ledgerPage(`/invoices/estimates/${reference}`, 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Estimate" role={page.access.role} />;
  const detail = await getEstimateDetail(page.ctx, reference);
  if (!detail) notFound();
  const { doc } = detail;
  const canWrite = page.can('invoice:write');
  const editable = canWrite && (doc.estimateStatus === 'draft' || doc.estimateStatus === 'sent');
  const title = doc.number ? `Estimate ${doc.number}` : 'Draft estimate';
  const [lists, files] = await Promise.all([
    editable ? invoiceEditorLists(page.ctx) : Promise.resolve(null),
    listEstimateFiles(page.ctx, doc.id),
  ]);
  const emailed = detail.emails.length > 0;
  return (
    <Page
      title={title}
      subtitle={`${doc.customer.name} · ${formatCents(doc.totalCents, doc.currency)}${doc.expiresOn ? ` · good until ${formatIsoDate(doc.expiresOn)}` : ''}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <EstimateStatusBadge status={detail.shown} />
          <ButtonLink href={`/api/v1/estimates/${doc.id}/pdf`} variant="secondary" testId="estimate-pdf" file>
            PDF
          </ButtonLink>
          {canWrite && doc.number ? (
            <EstimateActions
              pricingPending={await pricingPending(page.ctx, doc.id).catch(() => false)}
              id={doc.id}
              number={doc.number}
              status={detail.shown}
              totalWords={formatCents(doc.totalCents, doc.currency)}
            />
          ) : null}
        </div>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          {doc.invoiceId ? (
            <p
              className="rounded-md border border-border-subtle bg-muted px-3 py-2 text-sm"
              data-testid="estimate-invoice-link"
            >
              This estimate became{' '}
              <Link
                href={routes.invoice(detail.invoiceNumber ?? doc.invoiceId)}
                className="font-medium underline"
              >
                {detail.invoiceNumber ? `invoice ${detail.invoiceNumber}` : 'a draft invoice'}
              </Link>
              .
            </p>
          ) : null}
          {detail.shown === 'expired' ? (
            <p className="rounded-md border border-warning/40 bg-warning-subtle px-3 py-2 text-sm text-warning-text">
              This estimate is past its good until date, so the customer can no longer accept it from the
              link. Change the date and send it again, or mark it accepted if they said yes.
            </p>
          ) : null}
          {doc.decidedAt && (doc.estimateStatus === 'accepted' || doc.estimateStatus === 'declined') ? (
            <p
              className="rounded-md border border-border-subtle bg-panel px-3 py-2 text-sm"
              data-testid="estimate-decision"
            >
              {doc.estimateStatus === 'accepted' ? 'Accepted' : 'Turned down'}{' '}
              {doc.decidedName ? `by ${doc.decidedName} ` : ''}on {when(doc.decidedAt)}.
              {doc.decidedNote ? ` Note: ${doc.decidedNote}` : ''}
            </p>
          ) : null}
          {editable && lists ? (
            <EstimateEditor
              initial={{
                id: doc.id,
                version: doc.version,
                status: doc.estimateStatus === 'sent' ? 'sent' : 'draft',
                emailed,
                discount: doc.discount ? { kind: doc.discount.kind, value: doc.discount.value } : null,
                files,
                number: doc.number,
                customerId: doc.customer.id,
                issueDate: doc.issueDate,
                expiresOn: doc.expiresOn,
                poNumber: doc.poNumber ?? '',
                memo: doc.memo ?? '',
                internalNote: doc.internalNote ?? '',
                lines: doc.lines.map((line) => ({
                  itemId: line.itemId,
                  description: line.description,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice,
                  accountId: line.accountId,
                  taxRateId: line.taxRateId,
                })),
              }}
              lists={lists}
              today={detail.today}
            />
          ) : (
            <Panel title="Lines" bodyClassName="p-0">
              <Table aria-label="Lines">
                <TableHead>
                  <tr>
                    <TableHeaderCell>Description</TableHeaderCell>
                    <TableHeaderCell numeric>Quantity</TableHeaderCell>
                    <TableHeaderCell numeric>Price</TableHeaderCell>
                    <TableHeaderCell numeric>Amount</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {doc.lines.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell>{line.description}</TableCell>
                      <TableCell numeric>{line.showQuantity ? quantityText(line.quantity) : ''}</TableCell>
                      <TableCell numeric>{line.showQuantity ? priceText(line.unitPrice) : ''}</TableCell>
                      <TableCell numeric>{formatCents(line.amountCents, doc.currency)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 px-4 py-3 text-sm">
                <dt className="text-fg-secondary">Subtotal</dt>
                <dd className="text-right tabular-nums">
                  {formatCents(doc.discount?.itemsSubtotalCents ?? doc.subtotalCents, doc.currency)}
                </dd>
                {doc.discount ? (
                  <>
                    <dt className="text-fg-secondary">{doc.discount.label}</dt>
                    <dd className="text-right tabular-nums" data-testid="estimate-discount">
                      {formatCents(doc.discount.amountCents, doc.currency)}
                    </dd>
                  </>
                ) : null}
                <dt className="text-fg-secondary">Tax</dt>
                <dd className="text-right tabular-nums">{formatCents(doc.taxCents, doc.currency)}</dd>
                <dt className="font-semibold">Total</dt>
                <dd className="text-right font-semibold tabular-nums">
                  {formatCents(doc.totalCents, doc.currency)}
                </dd>
              </dl>
            </Panel>
          )}
          {!editable && files.length > 0 ? (
            <Panel title="Files">
              <InvoiceFiles invoiceId={doc.id} initial={files} canChange={false} documentKind="estimate" />
            </Panel>
          ) : null}
        </div>
        <div className="flex flex-col gap-4">
          <Panel title="Facts">
            <dl className="flex flex-col gap-2 text-sm">
              <Fact label="Customer" value={doc.customer.name} />
              <Fact label="Date" value={formatIsoDate(doc.issueDate)} />
              <Fact label="Good until" value={doc.expiresOn ? formatIsoDate(doc.expiresOn) : 'No end'} />
              <Fact label="In the books" value="Nothing. An estimate is only a price." />
            </dl>
          </Panel>
          <Panel title="Emails">
            {detail.emails.length === 0 ? (
              <p className="text-sm text-fg-secondary" data-testid="estimate-not-emailed">
                {!doc.number
                  ? 'Not sent yet.'
                  : doc.estimateStatus === 'sent'
                    ? editable
                      ? 'Marked as sent. Not emailed. Use Email it below to send it with the PDF and the accept link.'
                      : 'Marked as sent. Not emailed.'
                    : 'Marked as sent. Not emailed: it went to the customer another way.'}
              </p>
            ) : (
              <ul className="flex flex-col gap-3" data-testid="estimate-emails">
                {detail.emails.map((email) => (
                  <li key={email.id} className="text-sm">
                    <span className="block font-medium text-fg">{email.subject}</span>
                    <span className="block text-xs text-fg-muted">
                      {when(email.createdAt)} · to {email.to.join(', ')}
                    </span>
                    <span className="block text-xs text-fg-secondary">
                      {email.status === 'sent'
                        ? 'Sent'
                        : email.status === 'failed'
                          ? `Not sent: ${email.error ?? 'unknown problem'}`
                          : email.provider === 'outbox'
                            ? 'Kept on this server (no mail service set up here)'
                            : 'Waiting to send'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-fg-muted">
              {detail.linkViews === 0
                ? 'The customer has not opened the link yet.'
                : `The customer opened the link ${detail.linkViews === 1 ? 'once' : `${detail.linkViews} times`}.`}
            </p>
          </Panel>
          <Panel title="Timeline">
            <ul className="flex flex-col gap-2 text-sm" data-testid="estimate-timeline">
              {detail.timeline.map((event) => (
                <li key={event.id} className="flex flex-col">
                  <span className="text-fg">{VERB_WORDS[event.verb] ?? 'Updated'}</span>
                  <span className="text-xs text-fg-muted">
                    {when(event.at)}
                    {event.actorKind === 'customer' ? ' · the customer' : event.who ? ` · ${event.who}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </Page>
  );
}
