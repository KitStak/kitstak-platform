import 'server-only';
import Link from 'next/link';
import { AlarmClock, CalendarClock, HandCoins, Scale } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { agingReport } from '@/server/domain/aging-reads';
import { collectionsAttention } from '@/server/domain/collections-attention';
import { ledgerPage } from '@/server/page';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { AgingBar } from './aging-bar';
import { AsOfPicker } from './as-of-picker';
import { AttentionPanels } from './attention-panels';
import { AgingTable } from './aging-table';
import { FollowUpActions } from './follow-up-actions';
import { ProjectsChoicesProvider } from '@/features/projects/projects-choices';
import { projectsForTasks } from '@/server/domain/projects-tasks';

function Tile({
  label,
  value,
  hint,
  icon,
  tone,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly icon: React.ReactNode;
  readonly tone?: 'warning' | 'danger';
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs">
      <span className="flex items-center gap-2 text-xs font-medium text-fg-secondary">
        {icon}
        {label}
      </span>
      <span
        className={`text-2xl font-semibold tabular-nums ${tone === 'danger' ? 'text-danger-text' : tone === 'warning' ? 'text-warning-text' : 'text-fg'}`}
      >
        {value}
      </span>
      <span className="text-xs text-fg-muted">{hint}</span>
    </div>
  );
}

/** `/collections` (SPEC 6): who owes what, by age, as of any date, and who to follow up with first. */
export async function CollectionsPage({ asOf: rawAsOf }: { readonly asOf?: string }) {
  const page = await ledgerPage('/collections', 'collections');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Collections" role={page.access.role} />;
  const [report, attention] = await Promise.all([
    agingReport(page.ctx, rawAsOf && isIsoDate(rawAsOf) ? rawAsOf : null),
    collectionsAttention(page.ctx),
  ]);
  const canManage = page.can('collections:manage');
  const projects = canManage ? await projectsForTasks(page.ctx) : ({ available: false } as const);
  const canRecord = page.can('payment:record');
  const viewingPast = report.asOf !== report.today;
  const queue = report.customers.filter((row) => BigInt(row.pastDueCents) > BigInt(0)).slice(0, 6);
  const inDispute = BigInt(report.inDisputeCents);

  return (
    <Page
      title="Collections"
      subtitle="Money owed to you by age, and who to follow up with first."
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={routes.report('ar-aging')} variant="secondary">
            Aging report
          </ButtonLink>
          {canRecord ? <ButtonLink href={routes.newPayment()}>Record payment</ButtonLink> : null}
        </div>
      }
    >
      <ProjectsChoicesProvider
        value={projects.available ? { projects: projects.projects, people: projects.people } : null}
      >
        <div className="flex flex-col gap-5" data-testid="collections">
          <div className="flex flex-wrap items-end gap-3">
            <AsOfPicker path="/collections" asOf={report.asOf} today={report.today} />
            {viewingPast ? (
              <Link href="/collections" className="pb-1.5 text-sm text-fg-secondary underline">
                Back to today
              </Link>
            ) : null}
            {viewingPast ? (
              <Badge tone="info">Showing {formatIsoDate(report.asOf)}: what was open that day</Badge>
            ) : null}
          </div>

          {!viewingPast ? (
            <AttentionPanels
              attention={attention}
              customers={report.customers}
              today={report.today}
              canApprove={page.can('writeoff:approve')}
              canManage={canManage}
              canRecord={canRecord}
            />
          ) : null}

          {report.customers.length === 0 ? (
            <EmptyState
              title={viewingPast ? 'Nothing was open that day' : 'Nobody owes you anything right now'}
              description="Once invoices are sent, this page sorts what customers owe by age: not due yet, 1 to 30 days late, 31 to 60, 61 to 90 and over 90. Reminders go out on their own at 9:00 on working days."
              illustration="inbox"
              actions={
                page.can('invoice:write') ? (
                  <ButtonLink href={routes.newInvoice()}>New invoice</ButtonLink>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Tile
                  label="Customers owe you"
                  value={formatCents(report.totalCents)}
                  hint={`${report.customers.length} ${report.customers.length === 1 ? 'customer' : 'customers'}, after credits`}
                  icon={<HandCoins aria-hidden className="size-4" />}
                />
                <Tile
                  label="Past due"
                  value={formatCents(report.pastDueCents)}
                  hint="Invoices past their due date"
                  icon={<AlarmClock aria-hidden className="size-4" />}
                  tone={BigInt(report.pastDueCents) > BigInt(0) ? 'warning' : undefined}
                />
                <Tile
                  label="Over 90 days late"
                  value={formatCents(report.totals.over90)}
                  hint="The hardest to collect"
                  icon={<CalendarClock aria-hidden className="size-4" />}
                  tone={BigInt(report.totals.over90) > BigInt(0) ? 'danger' : undefined}
                />
                <Tile
                  label="In dispute"
                  value={formatCents(inDispute)}
                  hint="Still counted; left out of reminders"
                  icon={<Scale aria-hidden className="size-4" />}
                />
              </div>

              <Panel title="By age">
                <AgingBar buckets={report.totals} />
              </Panel>

              {queue.length > 0 && !viewingPast ? (
                <Panel
                  title="Follow up first"
                  action={<span className="text-xs text-fg-muted">Most past due first</span>}
                >
                  <ul className="grid gap-3 lg:grid-cols-2" data-testid="follow-up-queue">
                    {queue.map((row) => (
                      <li
                        key={row.customerId}
                        className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <Link
                              href={routes.customer(row.customerId)}
                              className="font-semibold text-fg hover:underline"
                            >
                              {row.name}
                            </Link>
                            <p className="text-xs text-fg-muted">
                              {row.oldestDaysPastDue
                                ? `Oldest ${row.oldestNumber} is ${row.oldestDaysPastDue} days late. `
                                : ''}
                              {row.lastReminderOn
                                ? `Last reminded ${formatIsoDate(row.lastReminderOn)}.`
                                : 'Not reminded yet.'}
                              {row.ownerName ? ` Followed up by ${row.ownerName}.` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            <span className="block text-lg font-semibold text-warning-text tabular-nums">
                              {formatCents(row.pastDueCents)}
                            </span>
                            <span className="block text-xs text-fg-muted">past due</span>
                          </div>
                        </div>
                        {row.promise ? (
                          <Badge tone="info">
                            Promised to pay by {formatIsoDate(row.promise.promisedDate)}. Reminders are
                            paused.
                          </Badge>
                        ) : null}
                        {!row.remindersOn ? (
                          <Badge tone="neutral">Reminders are off for this customer</Badge>
                        ) : null}
                        {canManage ? <FollowUpActions customer={row} today={report.today} /> : null}
                        {canRecord ? (
                          <Link
                            href={`${routes.newPayment()}?customer=${row.customerId}`}
                            className="text-sm text-fg-link underline"
                          >
                            They paid? Record the payment
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : null}

              <Panel
                title="By customer"
                bodyClassName="p-0"
                action={<span className="text-xs text-fg-muted">Click an amount to see its invoices</span>}
              >
                <AgingTable
                  customers={report.customers}
                  totals={report.totals}
                  inDisputeCents={report.inDisputeCents}
                  creditsCents={report.creditsCents}
                  totalCents={report.totalCents}
                  today={report.today}
                  asOf={report.asOf}
                  canManage={canManage}
                />
              </Panel>
              <p className="text-xs text-fg-muted">
                Credits are credit notes and payments not applied yet; they are taken off the total, never put
                in an age column. Amounts in dispute stay in their age column and are left out of reminders.
                Every number follows the books: the age columns less the credit notes equal Money owed to you,
                and payments not applied yet equal Customer credits.
              </p>
            </>
          )}
        </div>
      </ProjectsChoicesProvider>
    </Page>
  );
}
