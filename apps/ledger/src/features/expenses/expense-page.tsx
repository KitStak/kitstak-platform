import 'server-only';
import { ClosedMonthBanner } from '@/features/close/closed-month-banner';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Clock3, Pencil, Wallet } from 'lucide-react';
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
import {
  expenseFormData,
  getExpenseDetail,
  offeredApprovers,
  type ExpenseDetail,
} from '@/server/domain/expense-reads';
import { ledgerPage, type LedgerPage } from '@/server/page';
import { receiptRuleWords } from '@/lib/calc/expenses';
import { mileageWords } from '@/lib/calc/mileage';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import {
  ApproveExpenseButton,
  DeleteExpenseButton,
  PayThisBackLink,
  RejectExpenseButton,
  SubmitExpenseButton,
  VoidExpenseButton,
  WithdrawExpenseButton,
} from './expense-actions';
import { ExpenseEditor, type ExpensePrefill } from './expense-editor';
import { ExpenseReceipts } from './expense-receipts';
import { ExpenseKindChip, ExpenseStatusBadge } from './expense-status';
import { SyncChip } from '@/features/sync/sync-chip';

/** `/expenses/new` (SPEC 6): camera first on a phone, then the amount, the category and the job. */
export async function NewExpensePage({ prefill }: { readonly prefill?: ExpensePrefill } = {}) {
  const page = await ledgerPage('/expenses/new', 'expenses');
  if (page.locked) return null;
  if (page.blocked || !page.can('expense:submit'))
    return <PageBlocked title="New expense" role={page.access.role} />;
  const data = await expenseFormData(page.ctx);
  if (data.categories.length === 0) {
    return (
      <Page title="New expense">
        <EmptyState
          title="No categories yet"
          description="Expenses go to a category from the chart of accounts, like Travel and meals. Ask an admin to add one in Settings."
          illustration="workspace"
          actions={<ButtonLink href={routes.expenses()}>Back to Expenses</ButtonLink>}
        />
      </Page>
    );
  }
  return (
    <Page
      title="New expense"
      subtitle="Receipt first, then the amount and what it was for."
      actions={
        <ButtonLink href={routes.expenses()} variant="secondary">
          All expenses
        </ButtonLink>
      }
      width="full"
    >
      <ExpenseEditor data={data} existing={null} prefill={prefill} />
    </Page>
  );
}

/** `/expenses/[id]` (SPEC 6): one expense with its receipt, lines, approval, payment back and timeline. `?edit=1` changes a draft. */
export async function ExpensePage({
  refValue,
  edit,
}: {
  readonly refValue: string;
  readonly edit?: boolean;
}) {
  const page = await ledgerPage(`/expenses/${refValue}`, 'expenses');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Expense" role={page.access.role} />;
  const detail = await getExpenseDetail(page.ctx, decodeURIComponent(refValue));
  if (!detail) notFound();
  const label = detail.number ?? 'This expense';
  const changeable = detail.isMine && (detail.status === 'draft' || detail.status === 'rejected');
  if (edit && changeable && page.can('expense:submit')) {
    const data = await expenseFormData(page.ctx);
    return (
      <Page
        title={`Change ${label}`}
        width="full"
        actions={
          <ButtonLink href={routes.expense(detail.number ?? detail.id)} variant="secondary">
            Back to the expense
          </ButtonLink>
        }
      >
        <ExpenseEditor data={data} existing={detail} />
      </Page>
    );
  }
  return <ExpenseView page={page} detail={detail} />;
}

async function ExpenseView({ page, detail }: { readonly page: LedgerPage; readonly detail: ExpenseDetail }) {
  const label = detail.number ?? 'This expense';
  const changeable = detail.isMine && (detail.status === 'draft' || detail.status === 'rejected');
  const approvers = changeable ? await offeredApprovers(page.ctx) : [];
  const href = routes.expense(detail.number ?? detail.id);
  const canApproveNow = detail.status === 'submitted' && detail.approval.cannotApprove === null;
  const canVoid = detail.status === 'approved' && page.can('bill:enter') && detail.reach === 'all';
  const canPayBack = detail.kind === 'reimbursement' && detail.status === 'approved' && page.can('bill:pay');

  const actions = (
    <div className="flex flex-wrap gap-2">
      <ButtonLink href={routes.expenses()} variant="secondary">
        All expenses
      </ButtonLink>
      {changeable ? (
        <ButtonLink
          href={`${href}?edit=1`}
          variant="secondary"
          icon={<Pencil aria-hidden className="size-4" />}
          testId="expense-edit"
        >
          Change
        </ButtonLink>
      ) : null}
      {changeable ? <DeleteExpenseButton id={detail.id} label={label} /> : null}
      {detail.isMine && detail.status === 'submitted' ? (
        <WithdrawExpenseButton id={detail.id} label={label} />
      ) : null}
      {changeable ? (
        <SubmitExpenseButton
          id={detail.id}
          label={label}
          approvers={approvers}
          current={detail.approval.approverId}
        />
      ) : null}
      {canApproveNow ? (
        <RejectExpenseButton id={detail.id} label={label} person={detail.person.name} />
      ) : null}
      {canApproveNow ? (
        <ApproveExpenseButton
          id={detail.id}
          label={label}
          amount={detail.amountCents}
          spentOn={detail.spentOn}
          kind={detail.kind}
          person={detail.person.name}
        />
      ) : null}
      {canPayBack ? <PayThisBackLink id={detail.id} /> : null}
      {canVoid ? <VoidExpenseButton id={detail.id} label={label} /> : null}
    </div>
  );

  return (
    <Page
      title={`Expense ${detail.number ?? ''}`.trim()}
      subtitle={
        <span className="flex flex-wrap items-center gap-2">
          {detail.merchant ?? 'No store named'}
          <ExpenseStatusBadge kind={detail.kind} status={detail.status} />
          {page.can('ap:read') ? (
            <SyncChip
              ctx={page.ctx}
              localType={detail.kind === 'card' ? 'expense' : 'reimbursement'}
              localId={detail.id}
            />
          ) : null}
        </span>
      }
      actions={actions}
      width="full"
    >
      <div
        className="grid gap-4 lg:grid-cols-[minmax(280px,400px)_minmax(0,1fr)]"
        data-testid="expense-detail"
      >
        <div className="flex flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
          <Panel title={detail.mileage ? 'Photos' : 'The receipt'}>
            <ExpenseReceipts expenseId={detail.id} files={detail.files} canChange={false} />
            {detail.files.length === 0 && detail.receipt.needed && changeable ? (
              <p className="mt-2 text-xs text-warning-text">
                {receiptRuleWords(BigInt(detail.receipt.limitCents), formatCents)} Choose Change to add the
                photo.
              </p>
            ) : null}
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <StatusCallout detail={detail} />
          {detail.status === 'approved' || detail.status === 'paid' || detail.status === 'void' ? (
            <ClosedMonthBanner
              ctx={page.ctx}
              date={detail.spentOn}
              instead="It can still be paid back. A fix goes on an expense dated in an open month."
            />
          ) : null}
          <Panel>
            <dl className="grid gap-4 sm:grid-cols-3 xl:grid-cols-5">
              <Fact label="Amount" value={formatCents(detail.amountCents)} />
              <Fact label={detail.mileage ? 'Drove on' : 'Spent on'} value={formatIsoDate(detail.spentOn)} />
              <Fact
                label="Paid with"
                value={
                  detail.mileage
                    ? 'Their own car'
                    : detail.kind === 'card'
                      ? (detail.paidFrom?.label ?? 'Company card')
                      : 'Their own money'
                }
              />
              <Fact label="Whose" value={detail.isMine ? 'Yours' : detail.person.name} />
              <Fact label="Approver" value={detail.approval.approverName} />
            </dl>
            <div className="mt-3">
              <ExpenseKindChip kind={detail.kind} />
            </div>
            {detail.mileage ? (
              <p className="mt-3 text-sm text-fg-secondary" data-testid="expense-mileage">
                {mileageWords(detail.mileage.miles, detail.mileage.rate)}
                {detail.mileage.tripFrom || detail.mileage.tripTo
                  ? `, from ${detail.mileage.tripFrom ?? 'not given'} to ${detail.mileage.tripTo ?? 'not given'}`
                  : ''}
                .
              </p>
            ) : null}
            {detail.memo ? (
              <p className="mt-3 text-sm whitespace-pre-wrap text-fg-secondary">{detail.memo}</p>
            ) : null}
          </Panel>

          <Panel title="What it was for" bodyClassName="p-0">
            <Table aria-label="Lines" data-testid="expense-detail-lines">
              <TableHead>
                <tr>
                  <TableHeaderCell>Category</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">For</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {detail.lines.map((line) => (
                  <TableRow key={line.id}>
                    <TableCell>
                      <span className="block text-fg">{line.accountLabel}</span>
                      {line.memo ? (
                        <span className="block text-xs text-fg-secondary">{line.memo}</span>
                      ) : null}
                      <span className="block text-xs text-fg-muted md:hidden">
                        {[line.jobLabel, line.customerName].filter(Boolean).join(', ')}
                      </span>
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      {line.jobLabel ? <span className="block">Job {line.jobLabel}</span> : null}
                      {line.customerName ? (
                        <span className="block text-fg-secondary">{line.customerName}</span>
                      ) : null}
                      {!line.jobLabel && !line.customerName ? (
                        <span className="text-fg-muted">The company</span>
                      ) : null}
                    </TableCell>
                    <TableCell numeric>{formatCents(line.amountCents)}</TableCell>
                  </TableRow>
                ))}
                {detail.lines.length > 1 ? (
                  <TableRow className="font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="max-md:hidden" />
                    <TableCell numeric>{formatCents(detail.amountCents)}</TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
            {detail.lines.some((line) => line.jobLabel || line.customerName) ? (
              <p className="border-t border-border-subtle px-4 py-3 text-xs text-fg-muted">
                Lines for a client or a job count as cost for that client or job once approved.
              </p>
            ) : null}
          </Panel>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Timeline">
              <ol className="flex flex-col gap-2 text-sm" data-testid="expense-timeline">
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
            {detail.reach === 'all' ? (
              <Panel title="Entries">
                {detail.entries.length === 0 ? (
                  <p className="text-sm text-fg-secondary">
                    Nothing posted yet. An expense posts when it is approved.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2 text-sm" data-testid="expense-entries">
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

function StatusCallout({ detail }: { readonly detail: ExpenseDetail }) {
  const a = detail.approval;
  if (a.rejected) {
    return (
      <div
        role="status"
        className="rounded-lg border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger-text"
        data-testid="expense-sent-back"
      >
        <strong>Sent back{a.rejected.byName ? ` by ${a.rejected.byName}` : ''}:</strong> {a.rejected.note}{' '}
        {detail.isMine ? 'Change it, then send it again.' : ''}
      </div>
    );
  }
  if (detail.status === 'draft') {
    return (
      <div
        role="status"
        className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
      >
        A draft. It counts for nothing until it is sent and approved.
      </div>
    );
  }
  if (detail.status === 'submitted') {
    return (
      <div
        role="status"
        className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning-subtle px-4 py-3 text-sm text-fg"
        data-testid="expense-approval-callout"
      >
        <span className="flex items-center gap-2 font-medium">
          <Clock3 aria-hidden className="size-4 text-warning-text" />
          {a.sentToMe
            ? 'This expense is waiting for your approval.'
            : `Waiting for ${a.approverName ?? 'an approver'} to approve it.`}
        </span>
        <span className="text-fg-secondary">
          {a.sentToMe && a.cannotApprove
            ? a.cannotApprove
            : detail.isMine
              ? 'You can take it back to change it until it is approved.'
              : a.ruleWords}
        </span>
      </div>
    );
  }
  if (detail.status === 'approved') {
    return (
      <div
        role="status"
        className="flex items-center gap-2 rounded-lg border border-border-subtle bg-panel px-4 py-3 text-sm text-fg"
        data-testid="expense-approved-callout"
      >
        {detail.kind === 'reimbursement' ? <Wallet aria-hidden className="size-4 text-info-text" /> : null}
        {detail.kind === 'reimbursement'
          ? `Approved${a.approvedByName ? ` by ${a.approvedByName}` : ''}. ${detail.isMine ? 'You are' : `${detail.person.name ?? 'This person'} is`} owed ${formatCents(detail.amountCents)} until it is paid back.`
          : `Approved${a.approvedByName ? ` by ${a.approvedByName}` : ''}. It is recorded on ${detail.paidFrom?.label ?? 'the company card'}.`}
      </div>
    );
  }
  if (detail.status === 'paid' && detail.payment) {
    return (
      <div
        role="status"
        className="rounded-lg border border-success/40 bg-success-subtle px-4 py-3 text-sm text-success-text"
        data-testid="expense-paid-callout"
      >
        Paid back on {formatIsoDate(detail.payment.paidOn)} from {detail.payment.accountName}
        {detail.payment.number ? ` (${detail.payment.number})` : ''}.
      </div>
    );
  }
  if (detail.voided) {
    return (
      <div
        role="status"
        className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
      >
        Voided {detail.voided.at ? formatIsoDate(detail.voided.at.slice(0, 10)) : ''}. {detail.voided.reason}
      </div>
    );
  }
  return null;
}
