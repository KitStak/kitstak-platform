import 'server-only';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Scale } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { BANK_VIEWS, bankAccountView, type BankView } from '@/server/domain/bank-reads';
import { isDomainError } from '@/server/errors';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ImportStatementButton } from './import-dialog';
import { LineFilter } from './line-filter';
import { LineList } from './line-list';
import { RulesPanel } from './rules-panel';
import { balanceWords } from './words';

const VIEW_LABELS: Readonly<Record<BankView, string>> = {
  to_match: 'To match',
  matched: 'Matched',
  not_ours: 'Not ours',
  all: 'All',
};

const EMPTY: Readonly<Record<BankView, { readonly title: string; readonly text: string }>> = {
  to_match: {
    title: 'Every line is matched',
    text: 'Nothing waits for a match. Reconcile to the statement to finish, or bring in the next one.',
  },
  matched: {
    title: 'Nothing matched yet',
    text: 'Lines you confirm show here with what they are matched to.',
  },
  not_ours: {
    title: 'No lines marked not ours',
    text: 'A line the bank made by mistake is marked not ours with a note, and shows here.',
  },
  all: {
    title: 'No lines yet',
    text: 'Bring in a statement from this account. Ledger suggests a match for each line, and you confirm it.',
  },
};

function viewHref(
  id: string,
  view: BankView,
  query: { readonly from?: string; readonly to?: string; readonly q?: string },
): string {
  const params = new URLSearchParams({ view });
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.q) params.set('q', query.q);
  return `/bank/${encodeURIComponent(id)}?${params.toString()}`;
}

/** `/bank/[accountId]` (SPEC 6): lines with the suggested match beside each; Confirm, Pick another, Create from this line, Not ours; rules. */
export async function BankAccountPage({
  id,
  view: rawView,
  from,
  to,
  q,
}: {
  readonly id: string;
  readonly view?: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
}) {
  const page = await ledgerPage(`/bank/${id}`, 'bank');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Bank account" role={page.access.role} />;
  let data;
  try {
    data = await bankAccountView(page.ctx, id, { view: rawView, from, to, q });
  } catch (error) {
    if (isDomainError(error) && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const { account } = data;
  const canMatch = page.can('bank:reconcile');
  const filtered = Boolean(from || to || q);
  const tabs = (
    <nav
      aria-label="Views"
      className="flex max-w-full gap-1 overflow-x-auto px-4 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] sm:px-6 sm:[mask-image:none]"
    >
      {BANK_VIEWS.map((view) => (
        <Link
          key={view}
          href={viewHref(account.id, view, { from, to, q })}
          aria-current={view === data.view ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-sm font-medium whitespace-nowrap text-fg-secondary hover:text-fg aria-[current=page]:border-primary aria-[current=page]:text-fg"
          data-testid={`bank-view-${view}`}
        >
          {VIEW_LABELS[view]} <span className="text-fg-muted tabular-nums">{data.counts[view]}</span>
        </Link>
      ))}
    </nav>
  );
  return (
    <Page
      title={account.name}
      breadcrumbs={[{ label: 'Bank', href: routes.bank() }, { label: account.name }]}
      subtitle={`${account.kind === 'card' ? 'Card' : 'Bank account'} ${account.number}${account.last4 ? `, ending ${account.last4}` : ''}. In Ledger ${formatCents(account.ledgerBalanceCents)}${account.lastStatement ? `; statement ${formatCents(account.lastStatement.balanceCents)} on ${formatIsoDate(account.lastStatement.date)}` : ''}.`}
      tabs={tabs}
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink
            href={routes.reconcile(account.id)}
            variant="secondary"
            icon={<Scale aria-hidden className="size-4" />}
            testId="bank-reconcile"
          >
            Reconcile
          </ButtonLink>
          {canMatch ? (
            <ImportStatementButton
              key={account.id}
              accounts={[{ id: account.id, label: `${account.number} ${account.name}`, kind: account.kind }]}
              defaultAccountId={account.id}
              variant={data.counts.all === 0 ? 'primary' : 'secondary'}
            />
          ) : null}
        </div>
      }
      width="full"
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3" data-testid="bank-account-facts">
          <Fact
            label="In Ledger"
            value={formatCents(account.ledgerBalanceCents)}
            hint={balanceWords(account.kind, account.ledgerBalanceCents)}
          />
          <Fact
            label="To match"
            value={String(data.counts.to_match)}
            hint={data.counts.to_match === 0 ? 'Nothing waiting' : `${data.strongCount} with a close match`}
            tone={data.counts.to_match > 0 ? 'warning' : 'neutral'}
          />
          <Fact
            label="Matched"
            value={String(data.counts.matched)}
            hint={account.lastMatchedOn ? `Through ${formatIsoDate(account.lastMatchedOn)}` : 'None yet'}
          />
          <Fact
            label="Reconciled to"
            value={account.reconciledTo ? formatIsoDate(account.reconciledTo) : 'Not yet'}
            hint={account.reconciledTo ? 'Lines through it are settled' : 'Finish one on Reconcile'}
          />
        </div>
        {data.counts.all > 0 ? (
          <LineFilter
            accountId={account.id}
            view={data.view}
            from={from}
            to={to}
            q={q}
            canExport={page.can('export:run')}
          />
        ) : null}
        {data.lines.length === 0 ? (
          <EmptyState
            title={filtered ? 'Nothing matches' : EMPTY[data.view].title}
            description={filtered ? 'Try other dates or words.' : EMPTY[data.view].text}
            illustration={data.view === 'to_match' && data.counts.all > 0 ? 'favorites' : 'inbox'}
            actions={
              data.counts.all === 0 && canMatch ? (
                <ImportStatementButton
                  accounts={[
                    { id: account.id, label: `${account.number} ${account.name}`, kind: account.kind },
                  ]}
                  defaultAccountId={account.id}
                />
              ) : data.view === 'to_match' ? (
                <ButtonLink href={routes.reconcile(account.id)}>Reconcile now</ButtonLink>
              ) : undefined
            }
          />
        ) : (
          <LineList
            account={{ id: account.id, accountId: account.accountId, name: account.name, kind: account.kind }}
            lines={data.lines}
            options={data.options}
            canMatch={canMatch}
            view={data.view}
          />
        )}
        {data.truncated ? (
          <p className="text-xs text-fg-muted">
            Showing the first 300 lines. Pick dates above to see the rest.
          </p>
        ) : null}
        {canMatch ? (
          <RulesPanel
            bankAccountId={account.id}
            rules={data.rules}
            accounts={data.options.accounts}
            vendors={data.options.vendors}
          />
        ) : data.rules.length > 0 ? (
          <Panel title="Bank rules">
            <ul className="text-sm text-fg-secondary">
              {data.rules.map((rule) => (
                <li key={rule.id}>
                  When it says &ldquo;{rule.contains}&rdquo;: {rule.accountLabel ?? rule.vendorName}
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </div>
    </Page>
  );
}

function Fact({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly tone?: 'neutral' | 'warning';
}) {
  return (
    <div
      className={`rounded-xl border bg-panel px-3 py-2.5 shadow-xs ${tone === 'warning' ? 'border-warning/50' : 'border-border-subtle'}`}
    >
      <span className="block text-xs text-fg-muted">{label}</span>
      <span className="block text-lg font-semibold tabular-nums text-fg">{value}</span>
      <span className="block truncate text-xs text-fg-muted">{hint}</span>
    </div>
  );
}
