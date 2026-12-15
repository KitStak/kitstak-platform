import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { ClaimButton } from '@/features/welcome/claim-button';
import { AgingBar } from '@/features/collections/aging-bar';
import { ATTENTION_ANCHORS, collectionsSection } from '@/features/collections/anchors';
import { canClaimLedger } from '@/server/domain/access';
import { agingReport } from '@/server/domain/aging-reads';
import { moneyHeadline, needsYou } from '@/server/domain/home';
import { recentWorkflowReviews } from '@/server/domain/workflow-reviews';
import { billsHome } from '@/server/domain/payables-reads';
import { expensesHome } from '@/server/domain/expense-reads';
import { bankHome } from '@/server/domain/bank-reads';
import { closeHome } from '@/server/domain/close';
import { syncAttention } from '@/server/domain/sync-reads';
import { monthLabel } from '@/features/close/months';
import { ledgerPage } from '@/server/page';
import { formatCents } from '@/lib/money';
import { formatIsoDate } from '@/lib/dates';
import { landingPath } from '@/lib/permissions';
import { routes } from '@/lib/routes';

export const metadata: Metadata = { title: 'Home' };

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export default async function HomePage() {
  const page = await ledgerPage('/', 'home');
  if (page.locked) return null;
  // Approvers land on Bills and submitters on Expenses (SPEC 6): no money home for them.
  if (page.blocked) redirect(landingPath(page.access.role));
  const [headline, claimable, aging, needs, bills, expenses, bank, close, sync] = await Promise.all([
    moneyHeadline(page.ctx),
    canClaimLedger(page.ctx),
    agingReport(page.ctx),
    needsYou(page.ctx),
    page.can('ap:read') ? billsHome(page.ctx) : Promise.resolve(null),
    expensesHome(page.ctx),
    bankHome(page.ctx),
    closeHome(page.ctx, page.can('period:close')),
    page.can('sync:manage') ? syncAttention(page.ctx) : Promise.resolve(null),
  ]);
  const accounting = routes.settings('accounting');
  const reviews = await recentWorkflowReviews(page.ctx);
  const items = [
    sync?.reconnect && {
      href: accounting,
      text: 'QuickBooks asked to sign in again. Nothing is sent until you connect it',
      tone: 'danger',
    },
    sync &&
      sync.parked > 0 && {
        href: `${accounting}#problems`,
        text: `${plural(sync.parked, 'record did', 'records did')} not go to QuickBooks`,
        tone: 'danger',
      },
    sync &&
      sync.conflicts > 0 && {
        href: `${accounting}#conflicts`,
        text: `${plural(sync.conflicts, 'record was', 'records were')} changed in QuickBooks. Pick which version to keep`,
        tone: 'warning',
      },
    sync &&
      sync.made > 0 && {
        href: `${accounting}#made`,
        text: `${plural(sync.made, 'record was', 'records were')} made in QuickBooks, not in Ledger`,
        tone: 'info',
      },
    bills &&
      bills.waitingForMe > 0 && {
        href: '/bills?tab=waiting',
        text: `${plural(bills.waitingForMe, 'bill is', 'bills are')} waiting for your approval`,
        tone: 'warning',
      },
    bills &&
      bills.sentBackToMe > 0 && {
        href: '/bills?tab=drafts',
        text: `${plural(bills.sentBackToMe, 'bill was', 'bills were')} sent back to you to fix`,
        tone: 'danger',
      },
    expenses &&
      expenses.waitingForMe > 0 && {
        href: routes.expenses('waiting'),
        text: `${plural(expenses.waitingForMe, 'expense is', 'expenses are')} waiting for your approval`,
        tone: 'warning',
      },
    expenses &&
      expenses.sentBackToMe > 0 && {
        href: routes.expenses('mine'),
        text: `${plural(expenses.sentBackToMe, 'of your expenses was', 'of your expenses were')} sent back to you to fix`,
        tone: 'danger',
      },
    bills &&
      bills.pastDueCount > 0 && {
        href: routes.payBills(),
        text: `${formatCents(bills.pastDueCents)} in bills is past due`,
        tone: 'danger',
      },
    bills &&
      bills.receiptFlags > 0 && {
        href: '/bills?tab=waiting',
        text: `${plural(bills.receiptFlags, 'bill waiting for approval asks', 'bills waiting for approval ask')} for more than the warehouse received`,
        tone: 'warning',
      },
    needs.promisesMissed > 0 && {
      href: collectionsSection(ATTENTION_ANCHORS.promises),
      text: `${plural(needs.promisesMissed, 'promise to pay was', 'promises to pay were')} missed`,
      tone: 'danger',
    },
    needs.writeOffsWaiting > 0 &&
      page.can('writeoff:approve') && {
        href: collectionsSection(ATTENTION_ANCHORS.writeOffs),
        text: `${plural(needs.writeOffsWaiting, 'write off is', 'write offs are')} waiting for your approval`,
        tone: 'warning',
      },
    BigInt(aging.pastDueCents) > BigInt(0) && {
      href: routes.collections(),
      text: `${formatCents(aging.pastDueCents)} is past due. Follow up in Collections`,
      tone: 'warning',
    },
    needs.autoSendFailed > 0 && {
      href: routes.recurring(),
      text: `${plural(needs.autoSendFailed, 'recurring invoice', 'recurring invoices')} could not send on ${needs.autoSendFailed === 1 ? 'its' : 'their'} own. The ${needs.autoSendFailed === 1 ? 'draft waits' : 'drafts wait'} for you`,
      tone: 'danger',
    },
    needs.wmsChangedAfterSending > 0 && {
      href: `${routes.settings('apps')}#wms-changes`,
      text: `${plural(needs.wmsChangedAfterSending, 'sent invoice has a WMS bill', 'sent invoices have WMS bills')} that changed after sending. Credit or invoice the difference`,
      tone: 'warning',
    },
    needs.drafts > 0 && {
      href: routes.invoices('drafts'),
      text: `${plural(needs.drafts, 'invoice draft is', 'invoice drafts are')} waiting to be sent`,
      tone: 'info',
    },
    needs.disputesOpen > 0 && {
      href: collectionsSection(ATTENTION_ANCHORS.disputes),
      text: `${plural(needs.disputesOpen, 'dispute is', 'disputes are')} open`,
      tone: 'info',
    },
    needs.promisesDue > 0 && {
      href: routes.collections(),
      text: `${plural(needs.promisesDue, 'promise to pay comes', 'promises to pay come')} due in the next 2 days`,
      tone: 'info',
    },
    close.myTasksDue > 0 && {
      href: routes.close(),
      text: `${plural(close.myTasksDue, 'close task of yours is', 'close tasks of yours are')} due`,
      tone: 'warning',
    },
    close.monthToClose && {
      href: routes.closeMonth(close.monthToClose),
      text: `${monthLabel(close.monthToClose)} is not closed yet`,
      tone: 'info',
    },
    bank.unmatched > 0 && {
      href: routes.bank(),
      text: `${plural(bank.unmatched, 'bank line waits', 'bank lines wait')} for a match`,
      tone: 'warning',
    },
    needs.paymentsToDeposit > 0 && {
      href: '/payments?tab=deposits',
      text: `${plural(needs.paymentsToDeposit, 'payment you still have is', 'payments you still have are')} waiting to go to the bank`,
      tone: 'info',
    },
    bills &&
      bills.dueSoonCount > 0 &&
      page.can('bill:pay') && {
        href: routes.payBills(),
        text: `${plural(bills.dueSoonCount, 'bill comes', 'bills come')} due in the next 7 days, ${formatCents(bills.dueSoonCents)}`,
        tone: 'info',
      },
    expenses &&
      expenses.toPayBackCount !== null &&
      expenses.toPayBackCount > 0 &&
      page.can('bill:pay') && {
        href: routes.payExpenses(),
        text: `${formatCents(expenses.toPayBackCents ?? '0')} is owed to people for ${plural(expenses.toPayBackCount, 'expense', 'expenses')}. Pay them back`,
        tone: 'info',
      },
    needs.creditsToApply > 0 && {
      href: '/payments?tab=unapplied',
      text: `${plural(needs.creditsToApply, 'customer credit is', 'customer credits are')} waiting to be applied`,
      tone: 'info',
    },
  ].filter((item): item is { href: string; text: string; tone: string } => Boolean(item));
  return (
    <Page title="Home" subtitle="What customers owe you, what you owe, and what needs you.">
      <div className="flex flex-col gap-5">
        {reviews.length > 0 && (
          <Panel title="Recent activity from connected apps">
            <p>Latest three updates per source activity. Open the current records to confirm amounts.</p>
            <ul className="divide-y divide-border" data-testid="workflow-reviews">
              {reviews.map((r) => (
                <li key={r.id} className="py-2 break-words">
                  <p>
                    {r.day} UTC · {r.summary}
                  </p>
                  <p className="text-sm text-fg-secondary">Reference {r.reference}</p>
                  <Link className="underline" href={r.href}>
                    {r.action}
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {claimable ? (
          <Panel title="Nobody runs Ledger here yet">
            <div className="flex flex-wrap items-center justify-between gap-3" data-testid="claim-callout">
              <p className="text-base text-fg-secondary">
                You are an admin of {page.context.org.name}. Take over Ledger to give people their roles and
                close months.
              </p>
              <ClaimButton />
            </div>
          </Panel>
        ) : null}
        <Panel>
          <p className="text-lg text-fg" data-testid="money-headline">
            Customers owe you <strong className="tabular-nums">{formatCents(aging.openCents)}</strong> on open
            invoices.{' '}
            {BigInt(aging.creditsCents) > BigInt(0) ? (
              <>
                They also have <strong className="tabular-nums">{formatCents(aging.creditsCents)}</strong> in
                credits not used yet, so after credits it is{' '}
                <strong className="tabular-nums">{formatCents(aging.totalCents)}</strong>, the number
                Collections shows.{' '}
              </>
            ) : null}
            {BigInt(aging.pastDueCents) > BigInt(0) ? (
              <>
                <strong className="text-warning-text tabular-nums">{formatCents(aging.pastDueCents)}</strong>{' '}
                of it is past due.{' '}
              </>
            ) : null}
            You owe <strong className="tabular-nums">{formatCents(headline.youOweCents)}</strong> in bills
            dated through today
            {bills && BigInt(bills.dueSoonCents) > BigInt(0) ? (
              <>
                , <strong className="tabular-nums">{formatCents(bills.dueSoonCents)}</strong> due in the next
                7 days
              </>
            ) : null}
            .
          </p>
          {aging.customers.length > 0 ? (
            <div className="mt-4">
              <AgingBar buckets={aging.totals} />
            </div>
          ) : null}
        </Panel>
        {bank.accounts.length > 0 ? (
          <Panel
            title="Cash in the bank"
            action={
              <Link href={routes.bank()} className="text-sm font-medium text-fg-link hover:underline">
                Open Bank
              </Link>
            }
          >
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="home-cash">
              {bank.accounts.map((account) => (
                <li key={account.id}>
                  <Link
                    href={routes.bankAccount(account.id)}
                    className="block rounded-lg border border-border-subtle px-3 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className="block text-sm text-fg-secondary">{account.name}</span>
                    <span className="block text-lg font-semibold tabular-nums text-fg">
                      {formatCents(account.ledgerBalanceCents)}
                    </span>
                    <span className="block text-xs text-fg-muted">
                      {account.lastMatchedOn
                        ? `Matched to the bank through ${formatIsoDate(account.lastMatchedOn)}`
                        : 'Not matched to a statement yet'}
                      {account.unmatched > 0 ? `, ${account.unmatched} to match` : ''}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
        {items.length > 0 ? (
          <Panel title="Needs you">
            <ul className="divide-y divide-border-subtle" data-testid="needs-you">
              {items.map((item) => (
                <li key={item.text}>
                  <Link
                    href={item.href}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm text-fg hover:text-fg-link focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className={`size-2 rounded-full ${item.tone === 'danger' ? 'bg-danger' : item.tone === 'warning' ? 'bg-warning' : 'bg-info'}`}
                      />
                      {item.text}
                    </span>
                    <ArrowRight aria-hidden className="size-4 text-fg-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        ) : (
          <EmptyState
            title="Nothing needs you yet"
            description="Invoices to send, missed promises, disputes and payments to deposit show here as you start."
            illustration="notifications"
            actions={
              <div className="flex flex-wrap justify-center gap-2">
                <ButtonLink href={routes.welcome()}>Getting started</ButtonLink>
                {page.can('invoice:write') ? (
                  <ButtonLink href={routes.newInvoice()} variant="secondary">
                    New invoice
                  </ButtonLink>
                ) : null}
              </div>
            }
          />
        )}
      </div>
    </Page>
  );
}
