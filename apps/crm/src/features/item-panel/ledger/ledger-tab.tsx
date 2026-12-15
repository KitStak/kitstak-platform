'use client';
/**
 * Item panel "Money" tab on account items: KitStak Ledger money for this customer
 * (docs/ledger/SPEC.md 9.6). Balance, past due, in dispute, the oldest open invoice and how late it
 * is, a promise to pay, the open invoices (each opens in Ledger), and "Open in Ledger".
 *
 * Numbers come from the CRM server, which reads Ledger through @kitstak/ledger-bridge; nothing is
 * worked out here. People without the money right get the same tab with days and counts only.
 */
import type { ReactNode } from 'react';
import { ArrowUpRight, Columns3, EyeOff, Plus } from 'lucide-react';
import { AppIcon } from '@kitstak/ui/app-icon';
import { Button, EmptyState, Skeleton, StatusPill, buttonVariants, cn, toast } from '@/components/ui';
import { errorMessage } from '@/lib/hooks';
import { formatCents } from '@/lib/ledger-balance';
import type { ItemLedgerDto, ItemLedgerInvoice } from '@/server/services/ledger-bridge';
import { useAddBalanceColumn, useItemLedger } from './api';

const EXTERNAL = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** "Dec 11" (with the year when it is not this year). `YYYY-MM-DD` in, no time zone. */
function shortDay(iso: string | null): string {
  if (!iso) return 'No due date';
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  const date = new Date(Date.UTC(year, month - 1, day));
  const sameYear = year === new Date().getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
    timeZone: 'UTC',
  });
}

const late = (days: number): string => (days === 1 ? '1 day late' : `${days} days late`);

function LinkButton({
  href,
  children,
  icon,
  variant = 'secondary',
  testId,
}: {
  readonly href: string;
  readonly children: ReactNode;
  readonly icon?: ReactNode;
  readonly variant?: 'primary' | 'secondary' | 'ghost';
  readonly testId?: string;
}) {
  return (
    <a href={href} {...EXTERNAL} className={buttonVariants({ variant, size: 'sm' })} data-testid={testId}>
      {icon}
      {children}
    </a>
  );
}

function Stat({
  label,
  value,
  tone,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'danger' | 'warning';
  readonly testId?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border-subtle bg-panel px-3 py-2.5" data-testid={testId}>
      <div className="text-xs font-medium text-fg-muted">{label}</div>
      <div
        className={cn(
          'mt-0.5 truncate text-lg font-semibold tabular-nums text-fg',
          tone === 'danger' && 'text-danger-text',
          tone === 'warning' && 'text-warning-text',
        )}
      >
        {value}
      </div>
    </div>
  );
}

function InvoiceRow({
  invoice,
  moneyHidden,
}: {
  readonly invoice: ItemLedgerInvoice;
  readonly moneyHidden: boolean;
}) {
  return (
    <li>
      <a
        href={invoice.url}
        {...EXTERNAL}
        className="flex items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
        data-testid="crm-ledger-invoice"
      >
        <span className="w-24 shrink-0 font-medium text-fg">{invoice.number}</span>
        <span className="min-w-0 flex-1 truncate text-fg-secondary">
          Due {shortDay(invoice.dueDate)}
          {invoice.daysPastDue > 0 ? (
            <span className="text-danger-text"> · {late(invoice.daysPastDue)}</span>
          ) : null}
        </span>
        <StatusPill label={invoice.statusLabel} color={invoice.daysPastDue > 0 ? 'red' : 'blue'} />
        {moneyHidden || invoice.balanceCents === null ? null : (
          <span className="w-24 shrink-0 text-right font-medium tabular-nums text-fg">
            {formatCents(invoice.balanceCents)}
          </span>
        )}
        <ArrowUpRight aria-hidden className="size-3.5 shrink-0 text-icon" />
      </a>
    </li>
  );
}

function BalanceColumnOffer({
  data,
  itemId,
  boardId,
}: {
  readonly data: ItemLedgerDto;
  readonly itemId: string;
  readonly boardId: string;
}) {
  const add = useAddBalanceColumn(itemId, boardId);
  if (!data.balanceColumn.canAdd) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border-subtle px-3 py-2.5 text-sm text-fg-secondary">
      <Columns3 aria-hidden className="size-4 shrink-0 text-icon" />
      <span className="min-w-0 flex-1">
        Show every account&apos;s balance on this board, read live from Ledger.
      </span>
      <Button
        size="sm"
        variant="secondary"
        loading={add.isPending}
        data-testid="crm-ledger-add-column"
        onClick={() =>
          add.mutate(undefined, {
            onSuccess: () => toast.success('Balance column added'),
            onError: (error) => toast.error(errorMessage(error)),
          })
        }
      >
        <Plus aria-hidden className="size-4" />
        Add balance column
      </Button>
    </div>
  );
}

function Money({ data }: { readonly data: ItemLedgerDto }) {
  const balance = data.balance;
  if (!balance) return null;
  const oldest = balance.oldestOpen;
  const lateDays = oldest && oldest.daysPastDue > 0 ? oldest.daysPastDue : 0;
  if (data.moneyHidden) {
    return (
      <div className="grid gap-2 @md:grid-cols-2">
        <Stat label="Open invoices" value={String(balance.openCount)} testId="crm-ledger-open-count" />
        <Stat
          label="Oldest open invoice"
          value={lateDays > 0 ? late(lateDays) : 'On time'}
          tone={lateDays > 0 ? 'danger' : undefined}
        />
      </div>
    );
  }
  const money = (cents: string | null): string => (cents === null ? '' : formatCents(cents));
  return (
    <div className="grid gap-2 @md:grid-cols-3">
      <Stat label="Balance" value={money(balance.balanceCents)} testId="crm-ledger-balance" />
      <Stat
        label="Past due"
        value={money(balance.pastDueCents)}
        tone={
          balance.pastDueCents !== null && BigInt(balance.pastDueCents) > BigInt(0) ? 'danger' : undefined
        }
        testId="crm-ledger-past-due"
      />
      <Stat
        label="Oldest open invoice"
        value={oldest ? (lateDays > 0 ? late(lateDays) : 'On time') : 'None'}
        tone={lateDays > 0 ? 'danger' : undefined}
      />
      {balance.inDisputeCents !== null && BigInt(balance.inDisputeCents) > BigInt(0) ? (
        <Stat label="In dispute" value={money(balance.inDisputeCents)} tone="warning" />
      ) : null}
    </div>
  );
}

function PromiseNote({ data }: { readonly data: ItemLedgerDto }) {
  const promise = data.balance?.promise;
  if (!promise) return null;
  const amount = promise.amountCents === null ? '' : ` ${formatCents(promise.amountCents)}`;
  return (
    <p
      className={cn(
        'rounded-md px-3 py-2 text-sm',
        promise.status === 'missed' ? 'bg-danger-subtle text-danger-text' : 'bg-sunken text-fg-secondary',
      )}
      data-testid="crm-ledger-promise"
    >
      {promise.status === 'missed'
        ? `Promised to pay${amount} by ${shortDay(promise.date)}, and did not.`
        : `Promised to pay${amount} by ${shortDay(promise.date)}.`}
    </p>
  );
}

function TabSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-4" aria-busy="true">
      <Skeleton height={72} rounded="lg" />
      <Skeleton height={160} rounded="lg" />
    </div>
  );
}

export interface LedgerTabProps {
  readonly itemId: string;
  readonly boardId: string;
}

export function LedgerTab({ itemId, boardId }: LedgerTabProps) {
  const query = useItemLedger(itemId);
  if (query.isPending) return <TabSkeleton />;
  if (query.isError) {
    return (
      <EmptyState
        size="sm"
        illustration="error"
        title="Could not load money from Ledger"
        description={errorMessage(query.error)}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  const data = query.data;
  if (!data) return null;
  if (!data.available) {
    // A view only Ledger cannot add the customer, so there is nothing to offer (CR-4, F-127).
    if (data.reason !== 'not_linked' || data.readOnly) return null;
    return (
      <div className="flex flex-col gap-3 p-4" data-testid="crm-ledger-tab">
        <EmptyState
          size="sm"
          title="Not a Ledger customer yet"
          description="Add this account as a customer in Ledger to bill it. Its balance then shows here."
          actions={
            <LinkButton href={data.customersUrl} icon={<AppIcon app="ledger" size={16} />}>
              Open customers in Ledger
            </LinkButton>
          }
        />
        <BalanceColumnOffer data={data} itemId={itemId} boardId={boardId} />
      </div>
    );
  }
  return (
    <div className="@container flex flex-col gap-4 p-4" data-testid="crm-ledger-tab">
      {data.moneyHidden ? (
        <p className="flex items-center gap-2 text-xs text-fg-muted">
          <EyeOff aria-hidden className="size-3.5" />
          Amounts are hidden. Ask a Ledger admin if you need to see balances.
        </p>
      ) : null}
      <Money data={data} />
      <PromiseNote data={data} />
      {!data.moneyHidden && data.payments?.length ? (
        <section aria-label="Recently paid invoices">
          <h3 className="mb-1 text-sm font-semibold text-fg">Recently paid invoices</h3>
          <ul className="flex flex-col gap-1">
            {data.payments.map((p) => (
              <li key={p.number} className="flex items-center justify-between gap-2 text-sm">
                <a className="font-medium text-primary-text underline" href={p.url}>
                  {p.number}
                </a>
                <time dateTime={p.paidAt}>Paid {p.paidAt.slice(0, 10)} UTC</time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="crm-ledger-open">
        <h3 id="crm-ledger-open" className="mb-1 text-sm font-semibold text-fg">
          Open invoices
        </h3>
        {data.invoices.length === 0 ? (
          <p className="px-2 py-2 text-sm text-fg-muted">Nothing open. Every invoice is paid.</p>
        ) : (
          <ul className="flex flex-col">
            {data.invoices.map((invoice) => (
              <InvoiceRow key={invoice.number} invoice={invoice} moneyHidden={data.moneyHidden} />
            ))}
          </ul>
        )}
      </section>
      <div className="flex flex-wrap gap-2">
        {data.customerUrl ? (
          <LinkButton
            href={data.customerUrl}
            icon={<AppIcon app="ledger" size={16} />}
            testId="crm-ledger-open"
          >
            Open in Ledger
          </LinkButton>
        ) : null}
        {data.newInvoiceUrl ? (
          <LinkButton
            href={data.newInvoiceUrl}
            variant="ghost"
            icon={<Plus aria-hidden className="size-4" />}
          >
            New invoice
          </LinkButton>
        ) : null}
      </div>
      <BalanceColumnOffer data={data} itemId={itemId} boardId={boardId} />
    </div>
  );
}

/** One line under an account's name: "Owes $12,400 · 34 days past due". Reads the tab's query. */
export function LedgerHealthLine({
  data,
  onOpen,
}: {
  readonly data: ItemLedgerDto;
  readonly onOpen: () => void;
}) {
  if (!data.available || !data.headline) return null;
  const lateDays = data.balance?.oldestOpen?.daysPastDue ?? 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="inline-flex max-w-full items-center gap-2 rounded-full border border-border-subtle bg-panel px-2.5 py-1 text-xs font-medium text-fg-secondary hover:border-border-default hover:text-fg"
      data-testid="crm-ledger-health"
    >
      <AppIcon app="ledger" size={12} />
      {lateDays > 0 ? (
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: 'var(--danger)' }} />
      ) : null}
      <span className="truncate">{data.headline}</span>
    </button>
  );
}
