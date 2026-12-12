import 'server-only';
import { ClosedMonthBanner } from '@/features/close/closed-month-banner';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, CheckCircle2, Clock3, PackageSearch, Pencil } from 'lucide-react';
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
import { billFormData, getBillDetail, type BillDetail } from '@/server/domain/bill-reads';
import { billActionData } from '@/server/domain/payables-reads';
import { approverOptions } from '@/server/domain/bill-core';
import { isUuid } from '@/server/domain/_shared';
import { ledgerPage, type LedgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import {
  ApplyCreditForm,
  ApproveButton,
  DeleteDraftButton,
  RecheckButton,
  RecordBillPaymentButton,
  RequestApprovalButton,
  ScheduleButton,
  SendBackButton,
  UndoApplicationButton,
  VoidBillButton,
} from './bill-actions';
import { BillEditor } from './bill-editor';
import { BillFiles } from './bill-files';
import { BillStatusBadge, billDueWords, quantityWords, unitPriceWords } from './bill-status';
import { SyncChip } from '@/features/sync/sync-chip';

/** `/bills/new` (SPEC 6): drop the photo, fill vendor, dates and lines, send for approval. `?vendor=<id>` starts with a vendor. */
export async function NewBillPage({ vendor }: { readonly vendor?: string }) {
  const page = await ledgerPage('/bills/new', 'bills');
  if (page.locked) return null;
  if (page.blocked || !page.can('bill:enter'))
    return <PageBlocked title="New bill" role={page.access.role} />;
  const data = await billFormData(page.ctx);
  if (data.vendors.length === 0) {
    return (
      <Page title="New bill">
        <EmptyState
          title="Add a vendor first"
          description="A bill comes from a vendor. Vendors are shared with Crew and the warehouse, so a vendor added once shows everywhere."
          illustration="workspace"
          actions={<ButtonLink href={routes.vendors()}>Open Vendors</ButtonLink>}
        />
      </Page>
    );
  }
  return (
    <Page
      title="New bill"
      subtitle="Drop a photo or PDF of the bill, then fill in the vendor and what it is for."
      actions={
        <ButtonLink href={routes.bills()} variant="secondary">
          All bills
        </ButtonLink>
      }
      width="full"
    >
      <BillEditor
        data={data}
        existing={null}
        initialVendorId={
          vendor && isUuid(vendor) && data.vendors.some((row) => row.id === vendor) ? vendor : null
        }
      />
    </Page>
  );
}

/** `/bills/[ref]` (SPEC 6): one bill with its photo, lines, checks, approval, payments and timeline. `?edit=1` edits a draft. */
export async function BillPage({ refValue, edit }: { readonly refValue: string; readonly edit?: boolean }) {
  const page = await ledgerPage(`/bills/${refValue}`, 'bills');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Bill" role={page.access.role} />;
  const detail = await getBillDetail(page.ctx, decodeURIComponent(refValue));
  if (!detail) notFound();
  const label = detail.number ?? 'This bill';
  if (edit && detail.status === 'draft' && page.can('bill:enter')) {
    const data = await billFormData(page.ctx);
    return (
      <Page
        title={`Edit ${label}`}
        subtitle={detail.vendor.name}
        width="full"
        actions={
          <ButtonLink href={`/bills/${encodeURIComponent(detail.number ?? detail.id)}`} variant="secondary">
            Back to the bill
          </ButtonLink>
        }
      >
        <BillEditor data={data} existing={detail} initialVendorId={null} />
      </Page>
    );
  }
  return <BillView page={page} detail={detail} />;
}

async function BillView({ page, detail }: { readonly page: LedgerPage; readonly detail: BillDetail }) {
  const label = detail.number ?? 'This bill';
  const isBill = detail.kind === 'bill';
  const draft = detail.status === 'draft';
  const open =
    (detail.status === 'approved' || detail.status === 'scheduled') &&
    BigInt(detail.balanceCents) > BigInt(0);
  const actionData =
    detail.seesAll && !draft && detail.status !== 'void'
      ? await billActionData(page.ctx, { id: detail.id, kind: detail.kind, vendorId: detail.vendor.id })
      : null;
  const approvers = draft && page.can('bill:enter') ? await approverOptions(page.ctx) : [];
  const waiting = draft && detail.approval.requestedAt !== null;
  const canApproveNow = draft && detail.approval.cannotApprove === null;
  const href = `/bills/${encodeURIComponent(detail.number ?? detail.id)}`;

  const actions = (
    <div className="flex flex-wrap gap-2">
      <ButtonLink href={routes.bills()} variant="secondary">
        All bills
      </ButtonLink>
      {draft && page.can('bill:enter') ? (
        <ButtonLink
          href={`${href}?edit=1`}
          variant="secondary"
          icon={<Pencil aria-hidden className="size-4" />}
          testId="bill-edit"
        >
          Edit
        </ButtonLink>
      ) : null}
      {draft && page.can('bill:enter') ? <DeleteDraftButton id={detail.id} label={label} /> : null}
      {draft && !waiting && page.can('bill:enter') ? (
        <RequestApprovalButton
          id={detail.id}
          label={label}
          approvers={approvers}
          current={detail.approval.approverId}
        />
      ) : null}
      {draft && waiting && canApproveNow ? (
        <SendBackButton id={detail.id} label={label} enteredBy={detail.approval.enteredByName} />
      ) : null}
      {draft && canApproveNow ? (
        <ApproveButton
          id={detail.id}
          label={label}
          amount={detail.totalCents}
          billDate={detail.billDate}
          kind={detail.kind}
        />
      ) : null}
      {isBill && open && page.can('bill:pay') ? (
        <ScheduleButton
          id={detail.id}
          label={label}
          payOn={detail.payOn}
          today={detail.today}
          dueDate={detail.dueDate}
        />
      ) : null}
      {isBill && open && actionData && detail.approval.cannotPay === null ? (
        <RecordBillPaymentButton
          bill={{
            id: detail.id,
            label,
            vendorId: detail.vendor.id,
            vendorName: detail.vendor.name,
            balanceCents: detail.balanceCents,
            billDate: detail.billDate,
          }}
          accounts={actionData.accounts}
          today={detail.today}
        />
      ) : null}
      {!draft &&
      detail.status !== 'void' &&
      page.can('bill:enter') &&
      BigInt(detail.paidCents) === BigInt(0) &&
      BigInt(detail.creditedCents) === BigInt(0) ? (
        <VoidBillButton id={detail.id} label={label} />
      ) : null}
    </div>
  );

  return (
    <Page
      title={`${isBill ? 'Bill' : 'Vendor credit'} ${detail.number ?? ''}`.trim()}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          {detail.seesAll ? (
            <Link href={routes.vendor(detail.vendor.id)} className="hover:underline">
              {detail.vendor.name}
            </Link>
          ) : (
            detail.vendor.name
          )}
          <BillStatusBadge
            kind={detail.kind}
            status={detail.status}
            waiting={waiting}
            sentBack={Boolean(detail.approval.sentBack)}
            daysPastDue={detail.daysPastDue}
            paidCents={detail.paidCents}
          />
          {page.can('ap:read') ? (
            <SyncChip ctx={page.ctx} localType={detail.kind} localId={detail.id} />
          ) : null}
        </span>
      }
      actions={actions}
      width="full"
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(280px,420px)_minmax(0,1fr)]" data-testid="bill-detail">
        <div className="flex flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
          <Panel title="The paper bill">
            <BillFiles billId={detail.id} files={detail.files} canChange={false} />
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {draft ? null : (
            <ClosedMonthBanner
              ctx={page.ctx}
              date={detail.billDate}
              instead="A later payment can still pay it. To change the amount, enter a vendor credit dated in an open month."
            />
          )}
          {draft ? <ApprovalCallout detail={detail} canEnter={page.can('bill:enter')} /> : null}
          {detail.pulseRepeat ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-subtle px-4 py-3 text-sm text-fg"
              data-testid="bill-pulse-repeat"
            >
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-text" />
              <span>{detail.pulseRepeat.words}</span>
            </div>
          ) : null}
          {detail.voided ? (
            <div
              role="status"
              className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
            >
              Voided {detail.voided.at ? formatIsoDate(detail.voided.at.slice(0, 10)) : ''}.{' '}
              {detail.voided.reason}
            </div>
          ) : null}
          <Panel>
            <dl className="grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
              <Fact label="Total" value={formatCents(detail.totalCents)} />
              {!draft && detail.status !== 'void' ? (
                <Fact
                  label={isBill ? 'Left to pay' : 'Credit left'}
                  value={formatCents(detail.balanceCents)}
                />
              ) : null}
              <Fact label="Bill date" value={formatIsoDate(detail.billDate)} />
              {isBill ? (
                <Fact
                  label="Due"
                  value={`${formatIsoDate(detail.dueDate)}${detail.daysPastDue !== null && detail.daysPastDue > 0 ? `, ${billDueWords(detail.daysPastDue).toLowerCase()}` : ''}`}
                />
              ) : null}
              {detail.payOn ? <Fact label="Pay on" value={formatIsoDate(detail.payOn)} /> : null}
              <Fact label="Their number" value={detail.vendorRef ?? 'None'} />
              {detail.termsName ? <Fact label="Terms" value={detail.termsName} /> : null}
            </dl>
            {detail.memo ? (
              <p className="mt-3 text-sm whitespace-pre-wrap text-fg-secondary">{detail.memo}</p>
            ) : null}
          </Panel>

          <Panel title="Lines" bodyClassName="p-0">
            <Table aria-label="Lines" data-testid="bill-detail-lines">
              <TableHead>
                <tr>
                  <TableHeaderCell>What</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Account</TableHeaderCell>
                  <TableHeaderCell numeric className="max-md:hidden">
                    Quantity
                  </TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {detail.lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <span className="block text-fg">{line.description || 'No description'}</span>
                      <span className="block text-xs text-fg-muted md:hidden">{line.accountLabel}</span>
                      {line.customerName ? (
                        <span className="block text-xs text-fg-muted">For {line.customerName}</span>
                      ) : null}
                      {line.receipt ? (
                        <span
                          className={`mt-1 flex items-start gap-1 text-xs ${line.receipt.flagged ? 'text-warning-text' : 'text-success-text'}`}
                          data-testid={line.receipt.flagged ? 'receipt-flag' : 'receipt-ok'}
                        >
                          {line.receipt.flagged ? (
                            <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                          ) : (
                            <CheckCircle2 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                          )}
                          {line.receipt.words}
                        </span>
                      ) : line.wmsPoCode ? (
                        <span className="mt-1 flex items-center gap-1 text-xs text-fg-muted">
                          <PackageSearch aria-hidden className="size-3.5" /> {line.wmsPoCode}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-md:hidden">{line.accountLabel}</TableCell>
                    <TableCell numeric className="max-md:hidden">
                      {line.quantity !== null && line.unitPrice !== null
                        ? `${quantityWords(line.quantity)} at ${unitPriceWords(line.unitPrice)}`
                        : ''}
                    </TableCell>
                    <TableCell numeric>{formatCents(line.amountCents)}</TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-semibold">
                  <TableCell>Total</TableCell>
                  <TableCell className="max-md:hidden" />
                  <TableCell className="max-md:hidden" />
                  <TableCell numeric>{formatCents(detail.totalCents)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </Panel>

          <ChecksPanel detail={detail} canRecheck={page.can('bill:enter') || page.can('bill:approve')} />

          {detail.seesAll && !draft ? (
            <Panel title={isBill ? 'Payments and credits' : 'Where this credit went'} bodyClassName="p-0">
              {detail.payments.length === 0 ? (
                <p className="p-4 text-sm text-fg-secondary">
                  {isBill ? 'Nothing paid yet.' : 'Not used yet.'}
                  {isBill && open && page.can('bill:pay') && detail.approval.cannotPay
                    ? ` ${detail.approval.cannotPay}`
                    : ''}
                </p>
              ) : (
                <Table aria-label="Payments" data-testid="bill-payments">
                  <TableBody>
                    {detail.payments.map((row) => (
                      <TableRow key={row.applicationId} className={row.removed ? 'opacity-60' : undefined}>
                        <TableCell className="whitespace-nowrap">
                          {row.kind === 'payment' ? (
                            <span className="font-medium tabular-nums">{row.number}</span>
                          ) : (
                            <Link
                              href={`/bills/${encodeURIComponent(row.number ?? row.id)}`}
                              className="font-medium tabular-nums hover:underline"
                            >
                              {row.number}
                            </Link>
                          )}
                          <span className="block text-xs text-fg-muted">
                            {row.kind === 'payment' ? 'Payment' : isBill ? 'Vendor credit' : 'Bill'}
                            {row.removed ? ', removed' : ''}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {formatIsoDate(row.date)}
                        </TableCell>
                        <TableCell numeric>{formatCents(row.amountCents)}</TableCell>
                        <TableCell className="text-right">
                          {!row.removed && page.can('bill:pay') ? (
                            <UndoApplicationButton
                              applicationId={row.applicationId}
                              paymentId={row.id}
                              kind={row.kind}
                              label={`${row.number ?? 'This'}, ${formatCents(row.amountCents)}`}
                            />
                          ) : null}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {actionData && open && page.can('bill:pay') && (actionData.partners.length > 0 || !isBill) ? (
                <div className="border-t border-border-subtle p-4">
                  <ApplyCreditForm
                    creditId={detail.id}
                    partners={actionData.partners}
                    mode={isBill ? 'bill' : 'credit'}
                    leftCents={detail.balanceCents}
                  />
                </div>
              ) : null}
            </Panel>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Timeline">
              <ol className="flex flex-col gap-2 text-sm" data-testid="bill-timeline">
                {detail.timeline.map((item) => (
                  <li key={item.id} className="flex flex-col">
                    <span className="text-fg">
                      {item.verb}
                      {item.who ? <span className="text-fg-secondary"> by {item.who}</span> : null}
                    </span>
                    <span className="text-xs text-fg-muted tabular-nums">
                      {new Date(item.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                    {item.note ? <span className="text-xs text-fg-secondary">{item.note}</span> : null}
                  </li>
                ))}
              </ol>
            </Panel>
            {detail.seesAll ? (
              <Panel title="Entries">
                {detail.entries.length === 0 ? (
                  <p className="text-sm text-fg-secondary">
                    Nothing posted yet. A bill posts when it is approved.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2 text-sm" data-testid="bill-entries">
                    {detail.entries.map((entry) => (
                      <li key={entry.id} className="flex justify-between gap-3">
                        <Link href={`/journal/${entry.number}`} className="underline tabular-nums">
                          {entry.number}
                        </Link>
                        <span className="text-fg-secondary tabular-nums">
                          {entry.reverses ? 'Reversing, ' : ''}
                          {formatIsoDate(entry.entryDate)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            ) : null}
          </div>
        </div>
      </div>
    </Page>
  );
}

function ApprovalCallout({ detail, canEnter }: { readonly detail: BillDetail; readonly canEnter: boolean }) {
  const a = detail.approval;
  if (a.sentBack) {
    return (
      <div
        role="status"
        className="rounded-lg border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger-text"
        data-testid="bill-sent-back"
      >
        <strong>Sent back{a.sentBack.byName ? ` by ${a.sentBack.byName}` : ''}:</strong> {a.sentBack.note}{' '}
        {canEnter ? 'Edit it, then send it for approval again.' : ''}
      </div>
    );
  }
  const waiting = a.requestedAt !== null;
  return (
    <div
      role="status"
      className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning-subtle px-4 py-3 text-sm text-fg"
      data-testid="bill-approval-callout"
    >
      <span className="flex items-center gap-2 font-medium">
        <Clock3 aria-hidden className="size-4 text-warning-text" />
        {waiting
          ? a.isMine
            ? 'This bill is waiting for your approval.'
            : `Waiting for ${a.approverName ?? 'an approver'} to approve it.`
          : 'A draft. Send it for approval when it is ready.'}
      </span>
      <span className="text-fg-secondary">
        {a.enteredByName ? `Entered by ${a.enteredByName}. ` : ''}
        {a.cannotApprove && a.isMine ? a.cannotApprove : a.ruleWords}
      </span>
    </div>
  );
}

/** The temp agency hours row: billed hours against Crew's approved hours, shown only when Crew is there. */
function AgencyCheckRow({ detail }: { readonly detail: BillDetail }) {
  const agency = detail.agency;
  if (!agency || !agency.crewConnected) {
    return (
      <p className="text-fg-secondary" data-testid="agency-check">
        {detail.billedHours
          ? `Billed ${detail.billedHours} hours${detail.agencyWeekStart ? ` for the week of ${formatIsoDate(detail.agencyWeekStart)}` : ''}. `
          : ''}
        Connect Crew to check agency hours: Ledger compares the billed hours with the hours Crew approved for
        this agency and week.
      </p>
    );
  }
  if (!agency.headline) {
    return (
      <p className="text-fg-secondary" data-testid="agency-check">
        {agency.detail}
      </p>
    );
  }
  return (
    <p
      className={`flex items-start gap-2 ${agency.flagged ? 'text-warning-text' : 'text-success-text'}`}
      data-testid="agency-check"
    >
      {agency.flagged ? (
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      ) : (
        <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
      )}
      <span>
        <span className="font-medium" data-testid="agency-check-hours">
          {agency.headline}
        </span>{' '}
        {agency.detail}
        {detail.agencyWeekStart ? ` Week of ${formatIsoDate(detail.agencyWeekStart)}.` : ''}
      </span>
    </p>
  );
}

function ChecksPanel({ detail, canRecheck }: { readonly detail: BillDetail; readonly canRecheck: boolean }) {
  const hasPo = detail.lines.some((line) => line.wmsPoLineId);
  const showAgency = detail.vendor.isAgency && detail.kind === 'bill';
  if (!hasPo && !showAgency) return null;
  return (
    <Panel
      title="Checks"
      action={
        hasPo && detail.wmsConnected && canRecheck && detail.status !== 'void' ? (
          <RecheckButton id={detail.id} />
        ) : null
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="bill-checks">
        {hasPo ? (
          detail.wmsConnected ? (
            detail.receipt ? (
              <p
                className={`flex items-start gap-2 ${detail.receipt.flagged ? 'text-warning-text' : 'text-success-text'}`}
              >
                {detail.receipt.flagged ? (
                  <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                ) : (
                  <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" />
                )}
                {detail.receipt.flagged
                  ? 'A line bills more than the warehouse received, or costs more than the purchase order. See the marked lines. This warns; it does not block approval.'
                  : `Every matched line agrees with what the warehouse received, within ${(detail.receipt.toleranceBp / 100).toFixed(detail.receipt.toleranceBp % 100 === 0 ? 0 : 2)}% of the order price.`}
              </p>
            ) : (
              <p className="text-fg-secondary">Not checked yet. Check again to compare with the warehouse.</p>
            )
          ) : (
            <p className="text-fg-secondary">
              This bill points at warehouse purchase orders, but the warehouse is not connected now, so it was
              not checked.
            </p>
          )
        ) : null}
        {showAgency ? <AgencyCheckRow detail={detail} /> : null}
      </div>
    </Panel>
  );
}
