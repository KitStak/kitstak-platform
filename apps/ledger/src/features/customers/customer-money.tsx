import 'server-only';
import Link from 'next/link';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge } from '@/components/ui';
import { AgingBar } from '@/features/collections/aging-bar';
import { FollowUpActions } from '@/features/collections/follow-up-actions';
import { ProjectsChoicesProvider } from '@/features/projects/projects-choices';
import { projectsForTasks } from '@/server/domain/projects-tasks';
import { agingReport } from '@/server/domain/aging-reads';
import { customerHistory } from '@/server/domain/customer-history';
import { listPayments } from '@/server/domain/payment-reads';
import type { LedgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

/** The money side of `/customers/[id]` (SPEC 6): what they owe by age, credits, payments, statement, and the collections history. */
export async function CustomerMoney({
  page,
  customerId,
  name,
  billingEmails,
}: {
  readonly page: LedgerPage;
  readonly customerId: string;
  readonly name: string;
  readonly billingEmails: readonly string[];
}) {
  const [report, payments, history] = await Promise.all([
    agingReport(page.ctx, null, customerId),
    listPayments(page.ctx, { tab: 'received', customerId }),
    customerHistory(page.ctx, customerId),
  ]);
  const row = report.customers[0] ?? null;
  const canManage = page.can('collections:manage');
  const projects = canManage ? await projectsForTasks(page.ctx) : ({ available: false } as const);
  const canRecord = page.can('payment:record');
  return (
    <>
      <Panel
        title="What they owe"
        className="lg:col-span-2"
        action={
          canRecord ? (
            <ButtonLink
              href={`${routes.newPayment()}?customer=${customerId}`}
              size="sm"
              testId="customer-record-payment"
            >
              Record payment
            </ButtonLink>
          ) : null
        }
      >
        <div className="flex flex-col gap-4" data-testid="customer-money">
          <dl className="grid gap-4 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-fg-secondary">Owes you</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatCents(row?.totalCents ?? '0')}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-secondary">Past due</dt>
              <dd
                className={`text-xl font-semibold tabular-nums ${row && BigInt(row.pastDueCents) > BigInt(0) ? 'text-warning-text' : ''}`}
              >
                {formatCents(row?.pastDueCents ?? '0')}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-secondary">Credits to apply</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatCents(row?.creditsCents ?? '0')}</dd>
            </div>
            <div>
              <dt className="text-xs text-fg-secondary">In dispute</dt>
              <dd className="text-xl font-semibold tabular-nums">
                {formatCents(row?.inDisputeCents ?? '0')}
              </dd>
            </div>
          </dl>
          {row ? (
            <AgingBar buckets={row.buckets} />
          ) : (
            <p className="text-sm text-fg-secondary">Nothing is open. Thank you, {name}.</p>
          )}
          {row?.promise ? (
            <Badge tone="info">
              Promised to pay by {formatIsoDate(row.promise.promisedDate)}. Reminders are paused.
            </Badge>
          ) : null}
          {row && row.credits.length > 0 ? (
            <p className="text-sm text-fg-secondary">
              Credits:{' '}
              {row.credits.map((credit) => (
                <Link
                  key={credit.id}
                  href={
                    credit.kind === 'credit_note'
                      ? routes.invoice(credit.number ?? credit.id)
                      : `/payments/${encodeURIComponent(credit.number ?? credit.id)}`
                  }
                  className="mr-3 underline"
                >
                  {credit.number} {formatCents(credit.leftCents)}
                </Link>
              ))}
              <span className="text-fg-muted">Open one to apply it or pay it back.</span>
            </p>
          ) : null}
          {canManage ? (
            <ProjectsChoicesProvider
              value={projects.available ? { projects: projects.projects, people: projects.people } : null}
            >
              <FollowUpActions
                customer={{
                  customerId,
                  name,
                  billingEmails,
                  invoices:
                    row?.invoices.map((invoice) => ({
                      id: invoice.id,
                      number: invoice.number,
                      balanceCents: invoice.balanceCents,
                      daysPastDue: invoice.daysPastDue,
                    })) ?? [],
                }}
                today={report.today}
              />
            </ProjectsChoicesProvider>
          ) : (
            <a
              href={`/api/v1/customers/${customerId}/statement`}
              target="_blank"
              rel="noopener"
              className="text-sm underline"
            >
              Statement PDF
            </a>
          )}
        </div>
      </Panel>
      <Panel title="Payments" bodyClassName="p-0">
        {payments.rows.length === 0 ? (
          <p className="p-4 text-sm text-fg-secondary">No payments from {name} yet.</p>
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="customer-payments">
            {payments.rows.slice(0, 12).map((payment) => (
              <li key={payment.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                <Link
                  href={`/payments/${encodeURIComponent(payment.number ?? payment.id)}`}
                  className="font-medium underline tabular-nums"
                >
                  {payment.number}
                </Link>
                <span className="text-fg-secondary tabular-nums">
                  {formatIsoDate(payment.receivedOn)}, {formatCents(payment.amountCents)}
                  {BigInt(payment.unappliedCents) > BigInt(0)
                    ? `, ${formatCents(payment.unappliedCents)} credit`
                    : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Collections history">
        {history.length === 0 ? (
          <p className="text-sm text-fg-secondary">
            Reminders, promises, statements and call notes show here.
          </p>
        ) : (
          <ol className="flex flex-col gap-3" data-testid="collections-history">
            {history.map((event) => (
              <li key={event.id} className="text-sm">
                <span className="block font-medium text-fg">{event.title}</span>
                <span className="block text-xs text-fg-muted">
                  {formatIsoDate(event.date)}
                  {event.actor ? ` · ${event.actor}` : ' · Ledger'}
                </span>
                {event.detail ? (
                  <span className="block text-xs whitespace-pre-wrap text-fg-secondary">{event.detail}</span>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </>
  );
}
