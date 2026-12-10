import 'server-only';
import Link from 'next/link';
import { Camera, Paperclip, Wallet } from 'lucide-react';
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
import { EXPENSE_TABS, expensesHome, listExpenses, type ExpenseTab } from '@/server/domain/expense-reads';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ExpenseKindChip, ExpenseStatusBadge } from './expense-status';

const TAB_LABELS: Readonly<Record<ExpenseTab, string>> = {
  mine: 'Mine',
  waiting: 'Waiting for approval',
  to_pay_back: 'To pay back',
  all: 'All',
};

const EMPTY: Readonly<Record<ExpenseTab, { readonly title: string; readonly text: string }>> = {
  mine: {
    title: 'No expenses yet',
    text: 'Bought something for work? Take a photo of the receipt, type the amount and pick a category. If you paid with your own money, the company pays you back once it is approved.',
  },
  waiting: {
    title: 'Nothing waiting for approval',
    text: 'When someone sends you an expense to approve, it shows here with its receipt. Approving it records it in the books.',
  },
  to_pay_back: {
    title: 'Nobody is waiting to be paid back',
    text: 'Approved expenses people paid with their own money wait here until you record the payment to them.',
  },
  all: {
    title: 'No expenses yet',
    text: 'Card spending and money to pay people back show here as your team adds them.',
  },
};

function tabHref(tab: ExpenseTab, q: string): string {
  const params = new URLSearchParams();
  params.set('tab', tab);
  if (q) params.set('q', q);
  return `/expenses?${params.toString()}`;
}

/** `/expenses` (SPEC 6): Mine, Waiting for approval, To pay back and All, by right. */
export async function ExpensesPage({ tab: rawTab, q: rawQ }: { readonly tab?: string; readonly q?: string }) {
  const page = await ledgerPage('/expenses', 'expenses');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Expenses" role={page.access.role} />;
  const q = rawQ?.trim().slice(0, 80) ?? '';
  const home = await expensesHome(page.ctx);
  // Approvers land on what waits for them when there is any; everyone else on their own.
  const wanted: ExpenseTab = (EXPENSE_TABS as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as ExpenseTab)
    : home && home.waitingForMe > 0
      ? 'waiting'
      : 'mine';
  const list = await listExpenses(page.ctx, { tab: wanted, q });
  const tab: ExpenseTab = list.tabs.includes(wanted) ? wanted : 'mine';
  const canSubmit = page.can('expense:submit');
  const canPay = page.can('bill:pay');
  const showPerson = tab !== 'mine';
  const tabs =
    list.tabs.length > 1 ? (
      <nav aria-label="Views" className="flex gap-1 overflow-x-auto px-6">
        {list.tabs.map((id) => (
          <Link
            key={id}
            href={tabHref(id, q)}
            aria-current={id === tab ? 'page' : undefined}
            className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
            data-testid={`expenses-tab-${id}`}
          >
            {TAB_LABELS[id]} <span className="text-fg-muted tabular-nums">{list.counts[id]}</span>
          </Link>
        ))}
      </nav>
    ) : undefined;
  const actions = (
    <div className="flex flex-wrap gap-2">
      {canPay && home && (home.toPayBackCount ?? 0) > 0 ? (
        <ButtonLink
          href={routes.payExpenses()}
          variant="secondary"
          icon={<Wallet aria-hidden className="size-4" />}
          testId="pay-people-back"
        >
          Pay people back
        </ButtonLink>
      ) : null}
      {canSubmit ? (
        <ButtonLink
          href={routes.newExpense()}
          icon={<Camera aria-hidden className="size-4" />}
          testId="new-expense"
        >
          New expense
        </ButtonLink>
      ) : null}
    </div>
  );
  const subtitle =
    list.reach === 'own'
      ? 'What you spent for work, and where each one is.'
      : list.reach === 'queue'
        ? 'Your expenses, and the ones sent to you to approve.'
        : 'Card spending and money to pay people back.';
  return (
    <Page title="Expenses" subtitle={subtitle} actions={actions} tabs={tabs}>
      <div className="flex flex-col gap-4">
        {home && (home.waitingForMe > 0 || home.sentBackToMe > 0 || (home.toPayBackCount ?? 0) > 0) ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3" data-testid="expenses-summary">
            {page.can('expense:approve') ? (
              <Summary
                label="Waiting for you"
                value={String(home.waitingForMe)}
                href={tabHref('waiting', '')}
                tone={home.waitingForMe > 0 ? 'warning' : 'neutral'}
              />
            ) : null}
            <Summary
              label="Sent back to you"
              value={String(home.sentBackToMe)}
              href={tabHref('mine', '')}
              tone={home.sentBackToMe > 0 ? 'danger' : 'neutral'}
            />
            {home.toPayBackCount !== null ? (
              <Summary
                label={`Owed to people (${home.toPayBackCount})`}
                value={formatCents(home.toPayBackCents ?? '0')}
                href={canPay ? routes.payExpenses() : tabHref('to_pay_back', '')}
                tone="neutral"
              />
            ) : null}
          </div>
        ) : null}
        {list.rows.length > 0 || q ? (
          <form action="/expenses" method="get" className="flex flex-wrap items-center gap-2" role="search">
            <input type="hidden" name="tab" value={tab} />
            <label htmlFor="expense-search" className="sr-only">
              Search expenses
            </label>
            <input
              id="expense-search"
              name="q"
              defaultValue={q}
              placeholder={list.reach === 'own' ? 'Number or store' : 'Number, store or person'}
              className="h-8 w-72 max-w-full rounded-md border border-border-input bg-panel px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-focus"
            />
            <button
              type="submit"
              className="h-8 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
            >
              Search
            </button>
          </form>
        ) : null}
        {list.rows.length === 0 ? (
          <EmptyState
            title={q ? 'Nothing matches' : EMPTY[tab].title}
            description={q ? 'Try an expense number, the store name or a person.' : EMPTY[tab].text}
            illustration="inbox"
            actions={
              !q && canSubmit && tab === 'mine' ? (
                <ButtonLink href={routes.newExpense()} icon={<Camera aria-hidden className="size-4" />}>
                  Add your first expense
                </ButtonLink>
              ) : undefined
            }
          />
        ) : (
          <Panel bodyClassName="p-0">
            <Table aria-label="Expenses" data-testid="expenses-table">
              <TableHead>
                <tr>
                  <TableHeaderCell>Expense</TableHeaderCell>
                  {showPerson ? <TableHeaderCell className="max-md:hidden">Person</TableHeaderCell> : null}
                  <TableHeaderCell className="max-md:hidden">Category</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Spent</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Status</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {list.rows.map((row) => (
                  <TableRow
                    key={row.id}
                    data-testid="expense-row"
                    className={row.waitingForMe ? 'bg-selected/40' : undefined}
                  >
                    <TableCell>
                      <Link
                        href={routes.expense(row.number ?? row.id)}
                        className="font-medium text-fg tabular-nums hover:underline"
                      >
                        {row.number ?? 'Draft'}
                      </Link>
                      <span className="block text-sm text-fg-secondary">
                        {row.merchant ?? 'No store named'}
                      </span>
                      <ExpenseKindChip kind={row.kind} />
                      <span className="mt-1 flex flex-wrap items-center gap-1 md:hidden">
                        <ExpenseStatusBadge kind={row.kind} status={row.status} />
                        <span className="text-xs text-fg-muted tabular-nums">
                          {formatIsoDate(row.spentOn)}
                        </span>
                      </span>
                      {showPerson ? (
                        <span className="block text-xs text-fg-muted md:hidden">{row.personName}</span>
                      ) : null}
                      {row.needsReceipt ? (
                        <span className="mt-1 flex items-center gap-1 text-xs text-warning-text">
                          <Paperclip aria-hidden className="size-3.5" /> Needs a receipt
                        </span>
                      ) : null}
                    </TableCell>
                    {showPerson ? (
                      <TableCell className="max-md:hidden">
                        <span className="block">{row.personName ?? 'Someone who left'}</span>
                        {row.status === 'submitted' && row.approverName ? (
                          <span className="block text-xs text-fg-muted">
                            {row.waitingForMe ? 'Waiting for you' : `With ${row.approverName}`}
                          </span>
                        ) : null}
                      </TableCell>
                    ) : null}
                    <TableCell className="max-md:hidden">
                      <span className="block">{row.category}</span>
                      {row.tag ? <span className="block text-xs text-fg-muted">For {row.tag}</span> : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums max-md:hidden">
                      {formatIsoDate(row.spentOn)}
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      <ExpenseStatusBadge kind={row.kind} status={row.status} />
                      {tab === 'mine' && row.status === 'submitted' && row.approverName ? (
                        <span className="block text-xs text-fg-muted">With {row.approverName}</span>
                      ) : null}
                    </TableCell>
                    <TableCell numeric className="font-medium">
                      {formatCents(row.amountCents)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        )}
      </div>
    </Page>
  );
}

function Summary({
  label,
  value,
  href,
  tone,
}: {
  readonly label: string;
  readonly value: string;
  readonly href: string;
  readonly tone: 'neutral' | 'warning' | 'danger';
}) {
  return (
    <Link
      href={href}
      className="flex min-w-0 flex-col gap-1 rounded-xl border border-border-subtle bg-panel px-3 py-2.5 shadow-xs hover:border-border-strong focus-visible:outline-2 focus-visible:outline-focus sm:px-4 sm:py-3"
    >
      <span className="text-xs font-medium text-fg-secondary">{label}</span>
      <span
        className={`truncate text-base font-semibold tabular-nums sm:text-xl ${tone === 'danger' ? 'text-danger-text' : tone === 'warning' ? 'text-warning-text' : 'text-fg'}`}
      >
        {value}
      </span>
    </Link>
  );
}
