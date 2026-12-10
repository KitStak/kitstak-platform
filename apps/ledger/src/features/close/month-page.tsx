import 'server-only';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, ArrowRight, CheckCircle2, CircleSlash, FileText, Lock, XCircle } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, ProgressBar } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { ProfitAndLossTable } from '@/features/reports/statement-tables';
import { accrualWords, closeMonthView, type CloseMonthView, type CloseStepView } from '@/server/domain/close';
import { closeTaskLinks, projectsForTasks } from '@/server/domain/projects-tasks';
import { isDomainError } from '@/server/errors';
import { ledgerPage } from '@/server/page';
import { reversalDate } from '@/lib/calc/accrual';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { AccrualReview, CloseMonthButton, ReopenMonthButton, StepTick, TaskList } from './month-actions';
import { monthLabel } from './months';

const STATUS = {
  done: { icon: CheckCircle2, words: 'Done', tone: 'success', iconClass: 'text-success-text' },
  blocked: { icon: XCircle, words: 'Must fix', tone: 'danger', iconClass: 'text-danger-text' },
  warning: { icon: AlertTriangle, words: 'Check this', tone: 'warning', iconClass: 'text-warning-text' },
  na: { icon: CircleSlash, words: 'Not needed', tone: 'neutral', iconClass: 'text-fg-muted' },
} as const;

function StepRow({
  step,
  month,
  canTick,
}: {
  readonly step: CloseStepView;
  readonly month: string;
  readonly canTick: boolean;
}) {
  const look =
    step.status === 'warning' && step.ticked ? { ...STATUS.done, words: 'Checked' } : STATUS[step.status];
  const Icon = look.icon;
  return (
    <li className="flex gap-3 py-3.5" data-testid="close-step" data-step={step.key} data-status={step.status}>
      <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${look.iconClass}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-fg">{step.title}</span>
          <Badge tone={look.tone}>{look.words}</Badge>
          {step.status === 'warning' && !step.ticked ? (
            <span className="text-xs text-fg-muted">Does not block once ticked</span>
          ) : null}
        </div>
        <p className="text-sm text-fg-secondary">{step.summary}</p>
        {step.items.length > 0 ? (
          <ul className="flex flex-col gap-1 text-sm">
            {step.items.slice(0, 8).map((item) => (
              <li key={`${item.label}${item.detail ?? ''}`} className="flex flex-wrap items-baseline gap-x-2">
                {item.href ? (
                  <Link href={item.href} className="font-medium text-fg-link hover:underline">
                    {item.label}
                  </Link>
                ) : (
                  <span className="font-medium text-fg">{item.label}</span>
                )}
                {item.detail ? <span className="text-fg-secondary">{item.detail}</span> : null}
              </li>
            ))}
            {step.items.length > 8 ? (
              <li className="text-fg-muted">and {step.items.length - 8} more</li>
            ) : null}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          {step.fixHref &&
          step.status !== 'done' &&
          step.status !== 'na' &&
          !(step.status === 'warning' && step.ticked) ? (
            step.fixHref.startsWith('http') ? (
              <a
                href={step.fixHref}
                className="inline-flex items-center gap-1 text-sm font-medium text-fg-link hover:underline"
              >
                {step.fixLabel ?? 'Fix it'} <ArrowRight aria-hidden className="size-3.5" />
              </a>
            ) : (
              <Link
                href={step.fixHref}
                className="inline-flex items-center gap-1 text-sm font-medium text-fg-link hover:underline"
              >
                {step.fixLabel ?? 'Fix it'} <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            )
          ) : null}
          {step.status === 'warning' ? (
            canTick ? (
              <StepTick month={month} stepKey={step.key} ticked={step.ticked !== null} disabled={false} />
            ) : step.ticked ? null : (
              <span className="text-xs text-fg-muted">Someone who closes months ticks this.</span>
            )
          ) : null}
          {step.ticked ? (
            <span className="text-xs text-fg-muted">
              Checked by {step.ticked.name} on {formatIsoDate(step.ticked.at.slice(0, 10))}
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function OrderNote({ view }: { readonly view: CloseMonthView }) {
  if (view.state === 'in_progress')
    return (
      <p
        className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
        data-testid="close-note"
      >
        {view.label} is still going. Get ahead on the checklist now; it can close from{' '}
        {formatIsoDate(reversalDate(view.month))}.
      </p>
    );
  if (view.state === 'waiting' && view.next)
    return (
      <p
        className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
        data-testid="close-note"
      >
        Months close in order.{' '}
        <Link href={routes.closeMonth(view.next)} className="font-medium text-fg-link hover:underline">
          Close {monthLabel(view.next)} first
        </Link>
        , then this one.
      </p>
    );
  return null;
}

function ClosedView({ view, canReopen }: { readonly view: CloseMonthView; readonly canReopen: boolean }) {
  const snap = view.snapshot;
  return (
    <div className="flex flex-col gap-5">
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs"
        data-testid="closed-banner"
      >
        <span className="flex items-center gap-2 text-sm text-fg">
          <Lock aria-hidden className="size-4 text-fg-secondary" />
          <span>
            <strong>Closed</strong>
            {view.closedAt ? ` on ${formatIsoDate(view.closedAt.slice(0, 10))}` : ''}
            {view.closedBy ? ` by ${view.closedBy}` : ''}. Nothing dated in {view.label} can change.
          </span>
        </span>
        <span className="flex flex-wrap gap-2">
          <ButtonLink
            href={`${routes.report('close-pack')}?month=${view.month}`}
            variant="secondary"
            icon={<FileText aria-hidden className="size-4" />}
          >
            Close pack
          </ButtonLink>
          {canReopen && view.latestClosed === view.month ? (
            <ReopenMonthButton month={view.month} label={view.label} />
          ) : null}
        </span>
      </section>
      {snap ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Panel title={`Profit and loss, ${view.label}`}>
            <ProfitAndLossTable report={snap.profitAndLoss} testId="snapshot-pl" />
          </Panel>
          <Panel title="What it closed on">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <Fact label="What you own" value={formatCents(snap.balanceSheet.assets.totalCents)} />
              <Fact label="What you owe" value={formatCents(snap.balanceSheet.liabilities.totalCents)} />
              <Fact label="Customers owed you" value={formatCents(snap.arAging.totalCents)} />
              <Fact label="Bills to pay" value={formatCents(snap.apAging.totalCents)} />
              <Fact
                label="Work done, not billed yet"
                value={view.postedAccrual ? formatCents(view.postedAccrual.totalCents) : formatCents(0)}
              />
              <Fact
                label="Trial balance"
                value={snap.trialBalance.balanced ? 'Balanced' : 'Does not balance'}
              />
            </dl>
            {view.postedAccrual?.entryNumber ? (
              <p className="mt-3 text-sm text-fg-secondary">
                Accrual{' '}
                <Link
                  href={`/journal/${view.postedAccrual.entryNumber}`}
                  className="text-fg-link hover:underline"
                >
                  {view.postedAccrual.entryNumber}
                </Link>{' '}
                on {formatIsoDate(view.monthEnd)}, reversed by{' '}
                {view.postedAccrual.reversalNumber ? (
                  <Link
                    href={`/journal/${view.postedAccrual.reversalNumber}`}
                    className="text-fg-link hover:underline"
                  >
                    {view.postedAccrual.reversalNumber}
                  </Link>
                ) : (
                  'its reversal'
                )}{' '}
                on {formatIsoDate(reversalDate(view.month))}.
              </p>
            ) : null}
          </Panel>
        </div>
      ) : null}
    </div>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="rounded-lg border border-border-subtle px-3 py-2">
      <dt className="text-xs text-fg-secondary">{label}</dt>
      <dd className="text-base font-semibold tabular-nums text-fg">{value}</dd>
    </div>
  );
}

/** `/close/[month]` (SPEC 6, 4.11): the checklist with each step's fix, the accrual review, the org's tasks, Close and Reopen; a closed month shows its saved snapshot. */
export async function CloseMonthPage({ month }: { readonly month: string }) {
  const page = await ledgerPage(`/close/${month}`, 'close');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Close a month" role={page.access.role} />;
  let view: CloseMonthView;
  try {
    view = await closeMonthView(page.ctx, month);
  } catch (error) {
    if (isDomainError(error) && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  if (view.state === 'future') notFound();
  const canClose = page.can('period:close');
  const closed = view.state === 'closed';
  const waiting = view.readiness.total - view.readiness.clear;
  const percent =
    view.readiness.total === 0 ? 100 : Math.round((view.readiness.clear / view.readiness.total) * 100);
  const accrualStep = view.steps.find((step) => step.key === 'accrual');
  const [projects, links] = await Promise.all([
    canClose && !closed ? projectsForTasks(page.ctx) : Promise.resolve({ available: false as const }),
    closeTaskLinks(page.ctx, view.tasks.map((task) => task.pmTaskId ?? '').filter(Boolean)),
  ]);
  const projectsLinks = Object.fromEntries(links);
  return (
    <Page
      title={`Close ${view.label}`}
      breadcrumbs={[{ label: 'Close', href: routes.close() }, { label: view.label }]}
      subtitle={
        closed
          ? 'The checklist as it stood when the month closed.'
          : 'Clear every step, tick the warnings you checked, then close. Months close in order.'
      }
      actions={
        closed ? null : canClose && view.state === 'next' ? (
          <CloseMonthButton
            month={view.month}
            label={view.label}
            ready={view.readiness.ready}
            accrualWords={accrualWords(view.month, view.accrual?.totalCents ?? null)}
            waiting={waiting}
          />
        ) : (
          <ButtonLink href={routes.close()} variant="secondary">
            All months
          </ButtonLink>
        )
      }
    >
      <div className="flex flex-col gap-5">
        {closed ? (
          <ClosedView view={view} canReopen={page.can('period:reopen')} />
        ) : (
          <OrderNote view={view} />
        )}
        {!closed && view.reopenReason ? (
          <p
            className="rounded-lg border border-warning-subtle bg-warning-subtle px-4 py-3 text-sm text-warning-text"
            data-testid="reopened-note"
          >
            Reopened{view.reopenedAt ? ` on ${formatIsoDate(view.reopenedAt.slice(0, 10))}` : ''}
            {view.reopenedBy ? ` by ${view.reopenedBy}` : ''}: {view.reopenReason}
          </p>
        ) : null}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-5">
            <Panel
              title="Checklist"
              action={
                <span
                  className="flex min-w-40 items-center gap-2 text-sm text-fg-secondary"
                  data-testid="close-progress"
                >
                  {view.readiness.clear} of {view.readiness.total} clear
                  <ProgressBar
                    value={percent}
                    tone={view.readiness.ready ? 'success' : 'primary'}
                    size="sm"
                    className="w-24"
                    label="Checklist progress"
                  />
                </span>
              }
            >
              <ol className="divide-y divide-border-subtle" data-testid="close-checklist">
                {view.steps.map((step) => (
                  <StepRow key={step.key} step={step} month={view.month} canTick={canClose && !closed} />
                ))}
              </ol>
            </Panel>
            <section id="accrual" className="scroll-mt-20">
              <Panel
                title="Work done, not billed yet"
                action={
                  accrualStep ? (
                    <Badge tone={accrualStep.status === 'done' ? 'success' : 'danger'}>
                      {accrualStep.status === 'done' ? 'Reviewed' : 'Not reviewed'}
                    </Badge>
                  ) : null
                }
              >
                {view.accrual ? (
                  <p className="mb-3 text-sm text-fg-secondary" data-testid="accrual-reviewed">
                    Reviewed by {view.accrual.name} on {formatIsoDate(view.accrual.at.slice(0, 10))}:{' '}
                    {BigInt(view.accrual.totalCents) > BigInt(0)
                      ? `${formatCents(view.accrual.totalCents)} to book`
                      : 'nothing to book'}
                    .{view.accrual.note ? ` ${view.accrual.note}` : ''}
                  </p>
                ) : null}
                {view.postedAccrual && !closed && BigInt(view.postedAccrual.totalCents) > BigInt(0) ? (
                  <p className="mb-3 text-sm text-fg-secondary">
                    An earlier close booked {formatCents(view.postedAccrual.totalCents)}. Closing again
                    replaces it with this review.
                  </p>
                ) : null}
                <AccrualReview
                  key={`${view.state}-${view.accrual?.at ?? 'none'}`}
                  month={view.month}
                  monthEndLabel={formatIsoDate(view.monthEnd)}
                  nextDayLabel={formatIsoDate(reversalDate(view.month))}
                  customers={view.customers}
                  initial={view.accrual?.rows ?? view.suggestedAccrual}
                  canEdit={canClose && !closed}
                />
              </Panel>
            </section>
          </div>
          <div className="flex flex-col gap-5 xl:sticky xl:top-4 xl:self-start">
            <Panel title="Your close tasks">
              <TaskList
                month={view.month}
                tasks={view.tasks}
                me={page.ctx.userId}
                canClose={canClose}
                locked={closed}
                people={view.people}
                projects={
                  projects.available ? { projects: projects.projects, people: projects.people } : null
                }
                projectsLinks={projectsLinks}
              />
              {page.can('settings:manage') ? (
                <Link
                  href={routes.settings('close')}
                  className="mt-3 inline-block text-sm font-medium text-fg-link hover:underline"
                >
                  Change the tasks for every month
                </Link>
              ) : null}
            </Panel>
            {!closed ? (
              <Panel title={view.readiness.ready ? 'Ready to close' : 'Before you close'}>
                <p className="text-sm text-fg-secondary" data-testid="close-ready-words">
                  {view.readiness.ready
                    ? view.state === 'next'
                      ? `Every step is clear. Closing locks everything dated in ${view.label}.`
                      : 'Every step is clear for now.'
                    : `${waiting} ${waiting === 1 ? 'thing is' : 'things are'} still open. Each one says what to do.`}
                </p>
                {!canClose ? (
                  <p className="mt-2 text-sm text-fg-muted">An owner or admin closes the month.</p>
                ) : null}
              </Panel>
            ) : null}
          </div>
        </div>
      </div>
    </Page>
  );
}
