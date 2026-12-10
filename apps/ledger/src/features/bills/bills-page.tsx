import 'server-only';
import Link from 'next/link';
import { Plus, Repeat, Wallet } from 'lucide-react';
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
import { BILL_TABS, listBills, type BillTab } from '@/server/domain/bill-reads';
import { billsHome } from '@/server/domain/payables-reads';
import { isUuid } from '@/server/domain/_shared';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { BillFlags, BillStatusBadge, billDueWords } from './bill-status';

const TAB_LABELS: Readonly<Record<BillTab, string>> = {
  waiting: 'Waiting for approval',
  to_pay: 'To pay',
  drafts: 'Drafts',
  paid: 'Paid',
  credits: 'Vendor credits',
  all: 'All',
};

const EMPTY: Readonly<Record<BillTab, { readonly title: string; readonly text: string }>> = {
  waiting: {
    title: 'Nothing waiting for approval',
    text: 'When someone sends a bill for approval it shows here, yours first. Approving it makes it money you owe.',
  },
  to_pay: {
    title: 'No bills to pay',
    text: 'Approved bills wait here by due date. Pay them one at a time, or several at once on Pay bills.',
  },
  drafts: {
    title: 'No drafts',
    text: 'A bill you saved to finish later shows here. It counts for nothing until it is approved.',
  },
  paid: {
    title: 'No paid bills yet',
    text: 'Bills you paid in full show here, with the payment that paid them.',
  },
  credits: {
    title: 'No vendor credits',
    text: 'When a vendor owes you money back, for a return or a mistake, enter it as a vendor credit and use it on their next bill.',
  },
  all: {
    title: 'No bills yet',
    text: 'A bill is what a vendor asks you to pay. Drop in a photo of it, fill in the vendor and the lines, and send it for approval.',
  },
};

function tabHref(tab: BillTab, q: string): string {
  const params = new URLSearchParams();
  params.set('tab', tab);
  if (q) params.set('q', q);
  return `/bills?${params.toString()}`;
}

/** `/bills` (SPEC 6): Waiting for approval (mine first), To pay, Drafts, Paid, Vendor credits, All. */
export async function BillsPage({
  tab: rawTab,
  q: rawQ,
  vendor,
}: {
  readonly tab?: string;
  readonly q?: string;
  readonly vendor?: string;
}) {
  const page = await ledgerPage('/bills', 'bills');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Bills" role={page.access.role} />;
  const seesAll = page.can('ap:read');
  const q = rawQ?.trim().slice(0, 80) ?? '';
  const first = await listBills(page.ctx, {
    tab: 'waiting',
    q,
    vendorId: vendor && isUuid(vendor) ? vendor : null,
  });
  // Approvers land on what waits for them; everyone else on what waits for approval when there is any, else To pay.
  const fallback: BillTab = !seesAll ? 'waiting' : first.counts.waiting > 0 ? 'waiting' : 'to_pay';
  const tab: BillTab = (BILL_TABS as readonly string[]).includes(rawTab ?? '')
    ? (rawTab as BillTab)
    : fallback;
  const list =
    tab === 'waiting'
      ? first
      : await listBills(page.ctx, { tab, q, vendorId: vendor && isUuid(vendor) ? vendor : null });
  const visibleTabs: readonly BillTab[] = seesAll ? BILL_TABS : ['waiting', 'all'];
  const home = seesAll ? await billsHome(page.ctx) : null;
  const canEnter = page.can('bill:enter');
  const canPay = page.can('bill:pay');
  const tabs = (
    <nav aria-label="Views" className="flex gap-1 overflow-x-auto px-6">
      {visibleTabs.map((id) => (
        <Link
          key={id}
          href={tabHref(id, q)}
          aria-current={id === tab ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
          data-testid={`bills-tab-${id}`}
        >
          {TAB_LABELS[id]} <span className="text-fg-muted tabular-nums">{list.counts[id]}</span>
        </Link>
      ))}
    </nav>
  );
  const actions = (
    <div className="flex flex-wrap gap-2">
      {canPay ? (
        <ButtonLink
          href={routes.payBills()}
          variant="secondary"
          icon={<Wallet aria-hidden className="size-4" />}
          testId="pay-bills"
        >
          Pay bills
        </ButtonLink>
      ) : null}
      {canEnter || seesAll ? (
        <ButtonLink
          href={routes.recurringBills()}
          variant="secondary"
          icon={<Repeat aria-hidden className="size-4" />}
          testId="recurring-bills"
        >
          Recurring
        </ButtonLink>
      ) : null}
      {canEnter ? (
        <ButtonLink href={routes.newBill()} icon={<Plus aria-hidden className="size-4" />} testId="new-bill">
          New bill
        </ButtonLink>
      ) : null}
    </div>
  );
  return (
    <Page
      title="Bills"
      subtitle={
        seesAll
          ? 'What vendors ask you to pay: approve it, then pay it.'
          : 'The bills sent to you to approve.'
      }
      actions={actions}
      tabs={tabs}
    >
      <div className="flex flex-col gap-4">
        {home && (home.waitingForMe > 0 || BigInt(home.pastDueCents) > BigInt(0) || home.dueSoonCount > 0) ? (
          <div className="grid grid-cols-3 gap-2 sm:gap-3" data-testid="bills-summary">
            <Summary
              label="Waiting for you"
              value={String(home.waitingForMe)}
              href={tabHref('waiting', '')}
              tone={home.waitingForMe > 0 ? 'warning' : 'neutral'}
            />
            <Summary
              label={`Due in 7 days (${home.dueSoonCount})`}
              value={formatCents(home.dueSoonCents)}
              href={canPay ? routes.payBills() : tabHref('to_pay', '')}
              tone="neutral"
            />
            <Summary
              label={`Past due (${home.pastDueCount})`}
              value={formatCents(home.pastDueCents)}
              href={tabHref('to_pay', '')}
              tone={home.pastDueCount > 0 ? 'danger' : 'neutral'}
            />
          </div>
        ) : null}
        <form action="/bills" method="get" className="flex flex-wrap items-center gap-2" role="search">
          <input type="hidden" name="tab" value={tab} />
          <label htmlFor="bill-search" className="sr-only">
            Search bills
          </label>
          <input
            id="bill-search"
            name="q"
            defaultValue={q}
            placeholder="Number, vendor or their bill number"
            className="h-8 w-72 max-w-full rounded-md border border-border-input bg-panel px-3 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-focus"
          />
          <button
            type="submit"
            className="h-8 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
          >
            Search
          </button>
        </form>
        {list.rows.length === 0 ? (
          <EmptyState
            title={q ? 'Nothing matches' : EMPTY[tab].title}
            description={
              q
                ? 'Try a bill number, a vendor name or the number on their bill.'
                : seesAll
                  ? EMPTY[tab].text
                  : 'When someone sends you a bill to approve, it shows here with its photo and lines.'
            }
            illustration="inbox"
            actions={
              canEnter && !q && (tab === 'all' || tab === 'drafts' || tab === 'waiting') ? (
                <ButtonLink href={routes.newBill()}>New bill</ButtonLink>
              ) : undefined
            }
          />
        ) : (
          <Panel bodyClassName="p-0">
            <Table aria-label="Bills" data-testid="bills-table">
              <TableHead>
                <tr>
                  <TableHeaderCell>Bill</TableHeaderCell>
                  <TableHeaderCell>Vendor</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Bill date</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Due</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Status</TableHeaderCell>
                  <TableHeaderCell numeric className="max-md:hidden">
                    Total
                  </TableHeaderCell>
                  <TableHeaderCell numeric>{tab === 'paid' ? 'Paid' : 'Left to pay'}</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {list.rows.map((row) => (
                  <TableRow
                    key={row.id}
                    data-testid="bill-row"
                    className={row.waitingForMe ? 'bg-selected/40' : undefined}
                  >
                    <TableCell className="whitespace-nowrap">
                      <Link
                        href={`/bills/${encodeURIComponent(row.number ?? row.id)}`}
                        className="font-medium text-fg tabular-nums hover:underline"
                      >
                        {row.number ?? 'Draft'}
                      </Link>
                      {row.kind === 'vendor_credit' ? (
                        <span className="block text-xs text-fg-muted">Vendor credit</span>
                      ) : null}
                      {row.vendorRef ? (
                        <span className="block text-xs text-fg-muted">Their no. {row.vendorRef}</span>
                      ) : null}
                      <span className="mt-1 flex flex-col items-start gap-1 md:hidden">
                        <BillStatusBadge
                          kind={row.kind}
                          status={row.status}
                          waiting={row.waiting}
                          sentBack={row.sentBack}
                          daysPastDue={row.daysPastDue}
                          paidCents={row.paidCents}
                        />
                        <BillFlags receipt={row.receiptFlag} agency={row.agencyFlag} />
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="block">{row.vendorName}</span>
                      {row.waiting && row.approverName ? (
                        <span className="block text-xs text-fg-muted">
                          {row.waitingForMe ? 'Waiting for you' : `With ${row.approverName}`}
                        </span>
                      ) : null}
                      <span className="md:hidden block text-xs text-fg-muted tabular-nums">
                        {formatIsoDate(row.billDate)}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums max-md:hidden">
                      {formatIsoDate(row.billDate)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap max-md:hidden">
                      <span className="tabular-nums">
                        {row.payOn ? `Pay ${formatIsoDate(row.payOn)}` : formatIsoDate(row.dueDate)}
                      </span>
                      {row.daysPastDue !== null ? (
                        <span
                          className={`block text-xs ${row.daysPastDue > 0 ? 'text-warning-text' : 'text-fg-muted'}`}
                        >
                          {billDueWords(row.daysPastDue)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      <span className="flex flex-col items-start gap-1">
                        <BillStatusBadge
                          kind={row.kind}
                          status={row.status}
                          waiting={row.waiting}
                          sentBack={row.sentBack}
                          daysPastDue={row.daysPastDue}
                          paidCents={row.paidCents}
                        />
                        <BillFlags receipt={row.receiptFlag} agency={row.agencyFlag} />
                      </span>
                    </TableCell>
                    <TableCell numeric className="max-md:hidden">
                      {formatCents(row.totalCents)}
                    </TableCell>
                    <TableCell numeric className="font-medium">
                      {tab === 'paid'
                        ? formatCents(row.paidCents)
                        : row.status === 'void'
                          ? ''
                          : formatCents(row.balanceCents)}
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
