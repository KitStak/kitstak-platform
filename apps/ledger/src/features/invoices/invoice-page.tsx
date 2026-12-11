import 'server-only';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { Fact } from '@/features/setup/parts';
import { getInvoiceDetail, invoiceEditorLists, type InvoiceDetail } from '@/server/domain/invoice-reads';
import { ledgerPage } from '@/server/page';
import { priceText, quantityText, ratePercent } from '@/lib/calc/invoice-math';
import { formatIsoDate } from '@/lib/dates';
import { formatCents, toCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ApplyCreditForm, CreditLineButton, InvoiceActions } from './invoice-actions';
import { DisputeLineButton, InvoiceCollectionsPanels, WriteOffButton } from './invoice-collections';
import { RefundButton } from '@/features/payments/payment-actions';
import { invoiceCollections } from '@/server/domain/payment-reads';
import { InvoiceEditor } from './invoice-editor';
import { InvoiceFiles } from './invoice-files';
import { listInvoiceFiles } from '@/server/domain/attachments';
import { estimateForInvoice } from '@/server/domain/estimate-reads';
import { InvoiceStatusBadge, SourceChip, dueWords } from './status';
import { SyncChip } from '@/features/sync/sync-chip';

const VERB_WORDS: Readonly<Record<string, string>> = {
  'invoice.created': 'Draft made',
  'credit_note.created': 'Draft made',
  'invoice.edited': 'Changed',
  'credit_note.edited': 'Changed',
  'invoice.sent': 'Sent by email',
  'invoice.marked_sent': 'Marked as sent',
  'credit_note.issued': 'Issued',
  'invoice.resent': 'Sent again',
  'credit_note.resent': 'Sent again',
  'invoice.viewed': 'Viewed by the customer',
  'invoice.voided': 'Voided',
  'credit_note.voided': 'Voided',
  'invoice.link_made': 'View link copied',
  'credit_note.link_made': 'View link copied',
  'invoice.credited': 'Credit note applied',
  'credit_note.applied': 'Applied to an invoice',
  'credit_note.unapplied': 'Removed from an invoice',
  'invoice.paid': 'Payment applied',
  'invoice.unpaid': 'Payment removed',
  'writeoff.posted': 'Written off',
  'writeoff.requested': 'Write off sent for approval',
  'writeoff.declined': 'Write off turned down',
  'writeoff.reversed': 'Write off undone',
  'dispute.opened': 'Dispute opened',
  'dispute.resolved': 'Dispute resolved',
  'promise.made': 'Promise to pay',
  'reminder.sent': 'Payment reminder sent',
  'invoice.reminders_on': 'Reminders switched on',
  'invoice.reminders_off': 'Reminders switched off',
  'invoice.source_flagged': 'Changed in WMS after it was sent',
  'invoice.source_waiting': 'Waiting for the WMS bill',
  'invoice.source_handled': 'WMS change marked handled',
};

function when(at: string, timeZone: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString('en-US', {
        timeZone,
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

function timelineDetail(verb: string, before: unknown, after: unknown): string | null {
  const a = (after ?? {}) as Record<string, unknown>;
  const b = (before ?? {}) as Record<string, unknown>;
  if (verb.endsWith('.edited') && typeof b.totalCents === 'string' && typeof a.totalCents === 'string')
    return `Total ${formatCents(b.totalCents)} to ${formatCents(a.totalCents)}`;
  if (verb.endsWith('.voided') && typeof a.reason === 'string') return a.reason;
  if (verb === 'reminder.sent')
    return `${a.manual ? 'Sent by hand' : typeof a.daysPastDue === 'number' && a.daysPastDue < 0 ? 'Heads up before the due date' : typeof a.daysPastDue === 'number' ? `${a.daysPastDue} days past due` : ''}${Array.isArray(a.to) ? `, to ${a.to.join(', ')}` : ''}`;
  if (verb === 'dispute.opened' && typeof a.reason === 'string')
    return `${typeof a.line === 'string' ? `${a.line}: ` : ''}${a.reason}`;
  if (verb === 'dispute.resolved')
    return a.outcome === 'credited'
      ? `Credited${typeof a.creditNoteNumber === 'string' ? ` with ${a.creditNoteNumber}` : ''}`
      : 'Dropped, due again';
  if (verb === 'promise.made' && typeof a.promisedDate === 'string')
    return `By ${formatIsoDate(a.promisedDate)}`;
  if (verb.startsWith('writeoff.') && typeof a.amountCents === 'string')
    return `${formatCents(a.amountCents)}${typeof a.reason === 'string' ? `: ${a.reason}` : ''}`;
  if ((verb === 'invoice.paid' || verb === 'invoice.unpaid') && typeof a.amountCents === 'string')
    return `${formatCents(a.amountCents)}${typeof a.paymentNumber === 'string' ? ` from ${a.paymentNumber}` : ''}`;
  if (Array.isArray(a.to) && a.to.length > 0) return `To ${a.to.join(', ')}`;
  if (typeof a.amountCents === 'string')
    return `${formatCents(a.amountCents)}${typeof a.invoiceNumber === 'string' ? ` to ${a.invoiceNumber}` : typeof a.creditNoteNumber === 'string' ? ` from ${a.creditNoteNumber}` : ''}`;
  return null;
}

function Timeline({ detail }: { readonly detail: InvoiceDetail }) {
  return (
    <ol className="flex flex-col gap-3" data-testid="invoice-timeline">
      {detail.timeline.map((event) => (
        <li key={event.id} className="flex flex-col">
          <span className="text-sm font-medium text-fg">{VERB_WORDS[event.verb] ?? event.verb}</span>
          <span className="text-xs text-fg-muted">
            {when(event.at, detail.timeZone)}
            {event.actorKind === 'customer'
              ? ' · the customer'
              : event.actorName
                ? ` · ${event.actorName}`
                : event.actorKind !== 'user'
                  ? ' · Ledger'
                  : ''}
          </span>
          {timelineDetail(event.verb, event.before, event.after) ? (
            <span className="text-xs text-fg-secondary">
              {timelineDetail(event.verb, event.before, event.after)}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** `/invoices/[ref]` (SPEC 6): one invoice or credit note by number or id. Drafts edit in place. */
export async function InvoicePage({ refValue, edit }: { readonly refValue: string; readonly edit: boolean }) {
  const page = await ledgerPage(`/invoices/${refValue}`, 'invoices');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Invoice" role={page.access.role} />;
  const detail = await getInvoiceDetail(page.ctx, refValue);
  if (!detail) notFound();
  const { doc } = detail;
  const canWrite = page.can('invoice:write');
  const word = doc.kind === 'invoice' ? 'Invoice' : 'Credit note';
  const nothingApplied =
    toCents(doc.appliedCents) === BigInt(0) &&
    toCents(doc.creditedCents) === BigInt(0) &&
    toCents(doc.writtenOffCents) === BigInt(0);
  const editable = (doc.status === 'sent' || doc.status === 'open') && nothingApplied && !detail.monthClosed;
  const back = (
    <ButtonLink href={routes.invoices(doc.status === 'draft' ? 'drafts' : undefined)} variant="secondary">
      All invoices
    </ButtonLink>
  );
  const editorInitial = {
    id: doc.id,
    version: doc.version,
    customerId: doc.customer.id,
    issueDate: doc.issueDate,
    termsId: doc.termsId,
    dueDate: doc.dueDate,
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
    discount: doc.discount ? { kind: doc.discount.kind, value: doc.discount.value } : null,
  };

  if (doc.status === 'draft' || (edit && editable && canWrite)) {
    if (!canWrite) {
      return (
        <Page title={`Draft ${word.toLowerCase()}`} subtitle={doc.customer.name} actions={back}>
          <p className="text-sm text-fg-secondary">
            This draft is being written. It has no number and counts for nothing until it is sent.
          </p>
        </Page>
      );
    }
    const [lists, draftFiles, fromEstimate] = await Promise.all([
      invoiceEditorLists(page.ctx),
      listInvoiceFiles(page.ctx, doc.id),
      estimateForInvoice(page.ctx, doc.id),
    ]);
    const sent = doc.status !== 'draft';
    return (
      <Page
        title={sent ? `Change ${doc.number}` : `Draft ${word.toLowerCase()}`}
        subtitle={
          sent
            ? 'Saving reverses the old entry and posts the new one on the invoice date. The change is logged with before and after.'
            : `${doc.customer.name}. It gets its number when you ${doc.kind === 'invoice' ? 'send' : 'issue'} it.`
        }
        actions={back}
      >
        {!sent && doc.sourceFlag ? (
          <p className="mb-3 text-sm text-warning-text" role="status" data-testid="invoice-source-waiting">
            {doc.sourceFlag} Until then it cannot be sent.
          </p>
        ) : null}
        {doc.recurringInvoiceId ? (
          <p className="mb-3 text-sm text-fg-secondary">
            Made by a{' '}
            <Link href={`/invoices/recurring/${doc.recurringInvoiceId}`} className="underline">
              recurring invoice
            </Link>
            . Check it, then send it.
          </p>
        ) : null}
        {fromEstimate ? (
          <p className="mb-3 text-sm text-fg-secondary" data-testid="invoice-from-estimate">
            Made from estimate{' '}
            <Link href={routes.estimate(fromEstimate.number)} className="underline">
              {fromEstimate.number}
            </Link>
            . Check it, then send it.
          </p>
        ) : null}
        <InvoiceEditor
          kind={doc.kind}
          mode={sent ? 'sent' : 'draft'}
          number={doc.number}
          initial={editorInitial}
          lists={lists}
          today={detail.today}
        />
        {doc.kind === 'invoice' ? (
          <Panel title="Files" className="mt-4">
            <InvoiceFiles invoiceId={doc.id} initial={draftFiles} canChange />
          </Panel>
        ) : null}
      </Page>
    );
  }

  const overdue = detail.daysPastDue !== null && detail.daysPastDue > 0;
  const collections = await invoiceCollections(page.ctx, doc.id);
  const isOpen = doc.kind === 'invoice' && (doc.status === 'sent' || doc.status === 'partially_paid');
  const canRecord = page.can('payment:record');
  const canManage = page.can('collections:manage');
  const [files, fromEstimate] = await Promise.all([
    listInvoiceFiles(page.ctx, doc.id),
    estimateForInvoice(page.ctx, doc.id),
  ]);
  const canApprove = page.can('writeoff:approve');
  const disputable = canManage && isOpen;
  const creditable = canWrite && doc.kind === 'invoice' && doc.status !== 'void';
  const paid = toCents(doc.appliedCents) + toCents(doc.creditedCents) + toCents(doc.writtenOffCents);
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {back}
      {canWrite && editable ? (
        <ButtonLink
          href={`${routes.invoice(doc.number ?? doc.id)}?edit=1`}
          variant="secondary"
          testId="edit-sent"
        >
          Edit
        </ButtonLink>
      ) : null}
      {isOpen && canManage ? (
        <WriteOffButton
          invoiceId={doc.id}
          number={doc.number ?? 'this invoice'}
          balanceCents={doc.balanceCents}
          limitCents={collections.writeOffLimitCents}
          canApprove={canApprove}
          accounts={collections.expenseAccounts}
          today={detail.today}
          notBefore={doc.issueDate}
        />
      ) : null}
      {doc.kind === 'credit_note' && doc.status === 'open' && canRecord ? (
        <RefundButton
          from={{ kind: 'credit_note', id: doc.id }}
          leftCents={doc.balanceCents}
          banks={collections.banks}
          today={detail.today}
          notBefore={doc.issueDate}
          label={doc.number ?? 'this credit note'}
        />
      ) : null}
      {isOpen && canRecord ? (
        <ButtonLink
          href={`/payments/new?customer=${doc.customer.id}&invoice=${doc.id}`}
          testId="record-payment"
        >
          Record payment
        </ButtonLink>
      ) : null}
      <InvoiceActions
        id={doc.id}
        number={doc.number ?? word}
        kind={doc.kind}
        canWrite={canWrite}
        canResend={doc.status !== 'void'}
        canVoid={doc.status !== 'void' && nothingApplied && !detail.monthClosed}
        sendTo={doc.customer.billingEmails.join(', ')}
        emailed={detail.emails.length > 0}
      />
    </div>
  );
  return (
    <Page title={`${word} ${doc.number}`} subtitle={doc.customer.name} actions={actions}>
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]" data-testid="invoice-detail">
        <div className="flex min-w-0 flex-col gap-4">
          <Panel>
            <div className="flex flex-wrap items-center gap-2">
              <InvoiceStatusBadge status={doc.status} overdue={overdue} />
              <SourceChip source={doc.source} />
              <SyncChip ctx={page.ctx} localType={doc.kind} localId={doc.id} />
              {detail.monthClosed ? (
                <Badge icon={<Lock aria-hidden className="size-3" />}>Month closed</Badge>
              ) : null}
              {doc.status === 'void' && doc.voidReason ? (
                <span className="text-sm text-fg-secondary">Void: {doc.voidReason}</span>
              ) : null}
              {fromEstimate ? (
                <span className="text-sm text-fg-secondary" data-testid="invoice-from-estimate">
                  From estimate{' '}
                  <Link href={routes.estimate(fromEstimate.number)} className="underline">
                    {fromEstimate.number}
                  </Link>
                </span>
              ) : null}
            </div>
            <dl className="mt-4 grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <Fact label="Total" value={formatCents(doc.totalCents, doc.currency)} />
              <Fact
                label={doc.kind === 'invoice' ? 'Balance' : 'Credit left'}
                value={doc.status === 'void' ? formatCents(0) : formatCents(doc.balanceCents, doc.currency)}
              />
              <Fact
                label={doc.kind === 'invoice' ? 'Invoice date' : 'Date'}
                value={formatIsoDate(doc.issueDate)}
              />
              {doc.kind === 'invoice' ? (
                <Fact
                  label="Due"
                  value={`${formatIsoDate(doc.dueDate)}${detail.daysPastDue !== null ? `, ${dueWords(detail.daysPastDue).toLowerCase()}` : ''}`}
                />
              ) : null}
              {doc.kind === 'invoice' ? <Fact label="Terms" value={doc.termsName} /> : null}
              <Fact label="PO number" value={doc.poNumber} />
              {doc.creditForNumber ? <Fact label="Credit for" value={doc.creditForNumber} /> : null}
            </dl>
            {/* Sent documents only: a draft returns above (the type of doc.status here has no 'draft'). */}
            {doc.sourceFlag && doc.status !== 'void' ? (
              <p className="mt-3 text-sm text-warning-text" role="status" data-testid="invoice-source-flag">
                {doc.sourceFlag}
              </p>
            ) : null}
            {detail.monthClosed && doc.status !== 'void' ? (
              <p className="mt-3 text-sm text-fg-secondary">
                This {word.toLowerCase()} is in a closed month. To change it, make a credit note instead.
              </p>
            ) : null}
            {!nothingApplied && doc.status !== 'void' ? (
              <p className="mt-3 text-sm text-fg-secondary">
                Something is applied to it, so it cannot be changed or voided. Make a credit note to take
                money off.
              </p>
            ) : null}
          </Panel>

          <Panel title="Lines" bodyClassName="p-0">
            <Table aria-label="Lines" data-testid="invoice-lines">
              <TableHead>
                <tr>
                  <TableHeaderCell>Description</TableHeaderCell>
                  <TableHeaderCell numeric>Quantity</TableHeaderCell>
                  <TableHeaderCell numeric>Price</TableHeaderCell>
                  <TableHeaderCell>Tax</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                  {creditable || disputable ? <TableHeaderCell aria-label="Line actions" /> : null}
                </tr>
              </TableHead>
              <TableBody>
                {doc.lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <span className="block">{line.description}</span>
                      <span className="block text-xs text-fg-muted">{line.accountLabel}</span>
                      {line.inDispute ? (
                        <span className="mt-1 block">
                          <Badge tone="warning">In dispute</Badge>
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell numeric>{line.showQuantity ? quantityText(line.quantity) : ''}</TableCell>
                    <TableCell numeric>{line.showQuantity ? priceText(line.unitPrice) : ''}</TableCell>
                    <TableCell>
                      {line.rateMillionths !== null ? (
                        `${ratePercent(line.rateMillionths)}, ${formatCents(line.taxCents)}`
                      ) : (
                        <span className="text-fg-muted">None</span>
                      )}
                    </TableCell>
                    <TableCell numeric>{formatCents(line.amountCents, doc.currency)}</TableCell>
                    {creditable || disputable ? (
                      <TableCell>
                        <div className="flex flex-wrap justify-end gap-1">
                          {creditable ? <CreditLineButton invoiceId={doc.id} lineId={line.id} /> : null}
                          {disputable &&
                          !line.inDispute &&
                          toCents(line.amountCents) + toCents(line.taxCents) > BigInt(0) ? (
                            <DisputeLineButton
                              lineId={line.id}
                              description={line.description}
                              lineTotalCents={(toCents(line.amountCents) + toCents(line.taxCents)).toString()}
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 p-4 text-sm">
              {doc.discount ? (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">
                    {formatCents(doc.discount.itemsSubtotalCents, doc.currency)}
                  </dd>
                  <dt className="text-fg-secondary">{doc.discount.label}</dt>
                  <dd className="text-right tabular-nums" data-testid="discount-row">
                    {formatCents(doc.discount.amountCents, doc.currency)}
                  </dd>
                  <dt className="text-fg-secondary">Subtotal after discount</dt>
                  <dd className="text-right tabular-nums">{formatCents(doc.subtotalCents, doc.currency)}</dd>
                </>
              ) : (
                <>
                  <dt className="text-fg-secondary">Subtotal</dt>
                  <dd className="text-right tabular-nums">{formatCents(doc.subtotalCents, doc.currency)}</dd>
                </>
              )}
              {doc.taxByRate.map((rate) => (
                <div key={rate.taxRateId} className="contents">
                  <dt className="text-fg-secondary">
                    {rate.name} on {formatCents(rate.baseCents)}
                  </dt>
                  <dd className="text-right tabular-nums">{formatCents(rate.taxCents, doc.currency)}</dd>
                </div>
              ))}
              <dt className="font-semibold text-fg">Total</dt>
              <dd className="text-right font-semibold tabular-nums" data-testid="total">
                {formatCents(doc.totalCents, doc.currency)}
              </dd>
              {doc.kind === 'invoice' && doc.status !== 'void' ? (
                <>
                  <dt className="text-fg-secondary">Paid or credited</dt>
                  <dd className="text-right tabular-nums">{formatCents(paid, doc.currency)}</dd>
                  <dt className="font-semibold text-fg">Balance due</dt>
                  <dd className="text-right font-semibold tabular-nums" data-testid="balance">
                    {formatCents(doc.balanceCents, doc.currency)}
                  </dd>
                </>
              ) : null}
            </dl>
          </Panel>

          {doc.kind === 'credit_note' && doc.status === 'open' && canWrite ? (
            <Panel title="Apply this credit">
              <ApplyCreditForm
                creditNoteId={doc.id}
                balanceCents={doc.balanceCents}
                invoices={detail.openInvoices}
              />
            </Panel>
          ) : null}

          {detail.applications.length > 0 || detail.creditNotes.length > 0 ? (
            <Panel title={doc.kind === 'invoice' ? 'Credits' : 'Applied to'}>
              <ul className="flex flex-col gap-2 text-sm">
                {detail.applications.map((row) => (
                  <li key={row.id} className="flex justify-between gap-3">
                    <Link href={routes.invoice(row.otherNumber ?? row.otherId)} className="underline">
                      {row.otherNumber}
                    </Link>
                    <span className="tabular-nums">
                      {formatCents(row.amountCents)} on {formatIsoDate(row.appliedOn)}
                    </span>
                  </li>
                ))}
                {detail.creditNotes
                  .filter((note) => !detail.applications.some((row) => row.otherId === note.id))
                  .map((note) => (
                    <li key={note.id} className="flex justify-between gap-3">
                      <Link href={routes.invoice(note.number ?? note.id)} className="underline">
                        {note.number ?? 'Draft credit note'}
                      </Link>
                      <span className="tabular-nums">
                        {formatCents(note.totalCents)}, <InvoiceStatusBadge status={note.status} />
                      </span>
                    </li>
                  ))}
              </ul>
            </Panel>
          ) : null}

          {doc.memo ? (
            <Panel title="Note on the PDF">
              <p className="text-sm whitespace-pre-wrap text-fg">{doc.memo}</p>
            </Panel>
          ) : null}
        </div>

        <div className="flex flex-col gap-4">
          {doc.kind === 'invoice' && doc.status !== 'void' ? (
            <InvoiceCollectionsPanels
              invoiceId={doc.id}
              customerId={doc.customer.id}
              customerName={doc.customer.name}
              number={doc.number ?? 'this invoice'}
              open={isOpen}
              balanceCents={doc.balanceCents}
              daysPastDue={detail.daysPastDue ?? 0}
              data={collections}
              today={detail.today}
              canRecord={canRecord}
              canManage={canManage}
              canApprove={canApprove}
              billingEmails={doc.customer.billingEmails}
            />
          ) : null}
          <Panel title="Files">
            <InvoiceFiles
              invoiceId={doc.id}
              initial={files}
              canChange={page.can('invoice:write') && doc.status !== 'void'}
            />
          </Panel>
          <Panel title="Emails">
            {detail.emails.length === 0 ? (
              <p className="text-sm text-fg-secondary" data-testid="invoice-no-email">
                {doc.customer.billingEmails.length === 0
                  ? 'Ledger has not emailed this yet. The customer has no invoice email, so add one on the customer first.'
                  : 'Ledger has not emailed this yet. Use Email it above to send it with the PDF and a view link.'}
              </p>
            ) : (
              <ul className="flex flex-col gap-3" data-testid="invoice-emails">
                {detail.emails.map((email) => (
                  <li key={email.id} className="text-sm">
                    <span className="block font-medium text-fg">{email.subject}</span>
                    <span className="block text-xs text-fg-muted">
                      {when(email.createdAt, detail.timeZone)} · to {email.to.join(', ')}
                    </span>
                    <span className="block text-xs text-fg-secondary" data-testid="email-status">
                      {email.status === 'sent'
                        ? 'Sent'
                        : email.status === 'failed'
                          ? `Not sent: ${email.error ?? 'unknown problem'}`
                          : email.provider === 'outbox'
                            ? 'Kept on this server (no mail service set up here)'
                            : 'Waiting to send'}
                      {email.attachments.length > 0
                        ? ` · ${email.attachments.map((file) => `${file.filename}, ${Math.ceil(file.sizeBytes / 1024)} KB`).join(', ')}`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-fg-muted">
              {detail.linkViews === 0
                ? 'The customer has not opened the view link yet.'
                : `The view link was opened ${detail.linkViews === 1 ? 'once' : `${detail.linkViews} times`}.`}
            </p>
          </Panel>
          <Panel title="Entries">
            <ul className="flex flex-col gap-2 text-sm" data-testid="invoice-entries">
              {detail.entries.map((entry) => (
                <li key={entry.id} className="flex justify-between gap-3">
                  <Link href={`/journal/${entry.number}`} className="underline tabular-nums">
                    {entry.number}
                  </Link>
                  <span className="text-fg-secondary tabular-nums">
                    {entry.reverses ? 'Reversing, ' : ''}
                    {formatIsoDate(entry.entryDate)}, {formatCents(entry.totalCents)}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Timeline">
            <Timeline detail={detail} />
          </Panel>
        </div>
      </div>
    </Page>
  );
}
