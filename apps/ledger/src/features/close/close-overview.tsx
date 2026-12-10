import 'server-only';
import Link from 'next/link';
import { ArrowRight, Clock, Lock, PlayCircle } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, EmptyState, ProgressBar } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { closeOverview, type CloseMonthSummary } from '@/server/domain/close';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { monthLabel } from './months';

const STATE = {
  closed: { words: 'Closed', tone: 'success', icon: Lock },
  next: { words: 'Next to close', tone: 'info', icon: PlayCircle },
  waiting: { words: 'Waiting', tone: 'neutral', icon: Clock },
  in_progress: { words: 'This month', tone: 'neutral', icon: Clock },
  future: { words: 'Later', tone: 'neutral', icon: Clock },
} as const;

function MonthRow({ row, seesMoney }: { readonly row: CloseMonthSummary; readonly seesMoney: boolean }) {
  const look = STATE[row.state];
  const Icon = look.icon;
  return (
    <li data-testid="close-month-row" data-month={row.month} data-state={row.state}>
      <Link
        href={routes.closeMonth(row.month)}
        className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus sm:grid-cols-[auto_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
      >
        <Icon
          aria-hidden
          className={`size-5 ${row.state === 'closed' ? 'text-success-text' : row.state === 'next' ? 'text-info-text' : 'text-fg-muted'}`}
        />
        <span className="min-w-0">
          <span className="block font-medium text-fg">{row.label}</span>
          <span className="block truncate text-xs text-fg-muted">
            {row.beforeLedger
              ? 'Before Ledger: closed for good with every month before it'
              : row.state === 'closed'
                ? `Closed${row.closedAt ? ` ${formatIsoDate(row.closedAt.slice(0, 10))}` : ''}${row.closedBy ? ` by ${row.closedBy}` : ''}`
                : row.reopenReason
                  ? `Reopened: ${row.reopenReason}`
                  : look.words}
          </span>
        </span>
        <span className="hidden text-right text-sm sm:block">
          {seesMoney && row.incomeCents !== null ? (
            <>
              <span className="block text-xs text-fg-muted">Income</span>
              <span className="tabular-nums text-fg">{formatCents(row.incomeCents)}</span>
            </>
          ) : null}
        </span>
        <span className="hidden text-right text-sm sm:block">
          {seesMoney && row.netProfitCents !== null ? (
            <>
              <span className="block text-xs text-fg-muted">Net profit</span>
              <span
                className={`tabular-nums ${BigInt(row.netProfitCents) < BigInt(0) ? 'text-danger-text' : 'text-fg'}`}
              >
                {formatCents(row.netProfitCents)}
              </span>
            </>
          ) : null}
        </span>
        <Badge tone={look.tone}>{look.words}</Badge>
      </Link>
    </li>
  );
}

/** `/close` (SPEC 6): every month with books, its status, the saved figures of closed months with a lock, and the month that closes next. */
export async function CloseOverviewPage() {
  const page = await ledgerPage('/close', 'close');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Close" role={page.access.role} />;
  const overview = await closeOverview(page.ctx);
  const seesMoney = page.can('money:read');
  const r = overview.nextReadiness;
  return (
    <Page
      title="Close"
      subtitle="Check each finished month, then close it so its numbers stay put. Oldest first."
    >
      {overview.months.length === 0 ? (
        <EmptyState
          title="Nothing to close yet"
          description="Close starts with the first month that has invoices, bills or entries in Ledger. Send an invoice or bring in your opening balances, and that month shows here."
          illustration="board"
          actions={
            page.can('invoice:write') ? (
              <ButtonLink href={routes.newInvoice()}>New invoice</ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-5">
          {overview.next ? (
            <section
              className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-panel p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between"
              data-testid="close-next"
            >
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-xs font-semibold tracking-wide text-fg-muted uppercase">
                  Next to close
                </span>
                <span className="text-2xl font-semibold text-fg">{monthLabel(overview.next)}</span>
                {r ? (
                  <span className="flex items-center gap-3 text-sm text-fg-secondary">
                    <ProgressBar
                      value={r.total === 0 ? 100 : Math.round((r.clear / r.total) * 100)}
                      tone={r.ready ? 'success' : 'primary'}
                      label="Checklist progress"
                      className="w-40"
                    />
                    {r.ready
                      ? 'Every step is clear. Ready to close.'
                      : `${r.clear} of ${r.total} steps clear`}
                  </span>
                ) : null}
              </div>
              <ButtonLink
                href={routes.closeMonth(overview.next)}
                icon={<ArrowRight aria-hidden className="size-4" />}
                testId="open-next-close"
              >
                {r?.ready ? 'Close it' : 'Open the checklist'}
              </ButtonLink>
            </section>
          ) : (
            <p
              className="rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
              data-testid="close-all-done"
            >
              Every finished month is closed. {monthLabel(overview.today.slice(0, 7))} can close once it ends.
            </p>
          )}
          <Panel title="Months" bodyClassName="p-0">
            <ul className="divide-y divide-border-subtle" data-testid="close-months">
              {overview.months.map((row) => (
                <MonthRow key={row.month} row={row} seesMoney={seesMoney} />
              ))}
            </ul>
          </Panel>
          {overview.latestClosed ? (
            <p className="text-sm text-fg-secondary">
              The figures of a closed month come from its{' '}
              <Link
                href={`${routes.report('close-pack')}?month=${overview.latestClosed}`}
                className="font-medium text-fg-link hover:underline"
              >
                close pack
              </Link>
              , saved when it closed. Only the latest closed month can be reopened, by the owner, with a
              reason.
            </p>
          ) : null}
        </div>
      )}
    </Page>
  );
}
