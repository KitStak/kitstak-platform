import 'server-only';
import Link from 'next/link';
import { ArrowRight, CreditCard, Landmark, Scale } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  Badge,
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { bankOverview, type BankAccountSummary } from '@/server/domain/bank-reads';
import { ledgerPage } from '@/server/page';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { AccountDetailsButton, AddAccountButton, TransferButton, VoidTransferButton } from './bank-dialogs';
import { ImportStatementButton } from './import-dialog';
import { balanceWords } from './words';

/** `/bank` (SPEC 6): each bank and card account with its Ledger balance, last statement and lines to match. */
export async function BankPage({ importFor }: { readonly importFor?: string }) {
  const page = await ledgerPage('/bank', 'bank');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Bank" role={page.access.role} />;
  const data = await bankOverview(page.ctx, { explainGaps: true });
  const canMatch = page.can('bank:reconcile');
  const pickable = data.accounts.map((account) => ({
    id: account.id,
    label: `${account.number} ${account.name}${account.last4 ? ` (ending ${account.last4})` : ''}`,
    kind: account.kind,
  }));
  const chartPickable = data.accounts.map((account) => ({
    id: account.accountId,
    label: `${account.number} ${account.name}`,
  }));
  const nothingYet = data.accounts.every((account) => account.lines === 0);
  return (
    <Page
      title="Bank"
      subtitle={
        data.unmatchedTotal > 0
          ? `${data.unmatchedTotal} ${data.unmatchedTotal === 1 ? 'line waits' : 'lines wait'} for a match. Ledger suggests one for each; you confirm it.`
          : 'Bring in your bank and card statements. Ledger suggests a match for every line and you confirm it.'
      }
      actions={
        canMatch ? (
          <div className="flex flex-wrap gap-2">
            {page.can('settings:manage') ? <AddAccountButton /> : null}
            {chartPickable.length > 1 ? <TransferButton accounts={chartPickable} today={data.today} /> : null}
            {pickable.length > 0 ? (
              <ImportStatementButton
                accounts={pickable}
                defaultAccountId={importFor ?? pickable[0]!.id}
                autoOpen={Boolean(importFor)}
              />
            ) : null}
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5">
        {data.accounts.length === 0 ? (
          <EmptyState
            title="No bank or card account yet"
            description="Add the bank account your customers pay into, and the company card if you have one. Then bring in a statement from each."
            illustration="board"
            actions={page.can('settings:manage') ? <AddAccountButton primary /> : undefined}
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2" data-testid="bank-accounts">
            {data.accounts.map((account) => (
              <AccountCard key={account.id} account={account} canMatch={canMatch} />
            ))}
          </div>
        )}
        {nothingYet && data.accounts.length > 0 ? (
          <Panel title="How matching to the bank works">
            <ol className="grid gap-3 text-sm text-fg-secondary md:grid-cols-3" data-testid="bank-how">
              <li>
                <strong className="block text-fg">1. Bring in a statement</strong>
                Download it from your bank&apos;s website as CSV, OFX or QFX and drop it here. Bringing in the
                same file twice adds nothing.
              </li>
              <li>
                <strong className="block text-fg">2. Confirm each match</strong>
                For every line Ledger looks for the payment, deposit, bill payment or card expense with the
                same amount and a close date. You confirm it with one click.
              </li>
              <li>
                <strong className="block text-fg">3. Reconcile</strong>
                Type the ending balance on the statement. When Ledger&apos;s cleared balance is the same to
                the cent, the account is reconciled.
              </li>
            </ol>
          </Panel>
        ) : null}
        {data.imports.length > 0 ? (
          <Panel title="Statements brought in" bodyClassName="p-0">
            <Table aria-label="Statements brought in" data-testid="bank-imports">
              <TableHead>
                <tr>
                  <TableHeaderCell>File</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Account</TableHeaderCell>
                  <TableHeaderCell numeric>New lines</TableHeaderCell>
                  <TableHeaderCell numeric className="max-md:hidden">
                    Already in Ledger
                  </TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {data.imports.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link
                        href={routes.bankAccount(row.bankAccountId)}
                        className="font-medium text-fg hover:underline"
                      >
                        {row.fileName ?? 'Statement'}
                      </Link>
                      <span className="block text-xs text-fg-muted">
                        {row.format.toUpperCase()}, {formatIsoDate(row.at.slice(0, 10))}
                        {row.by ? ` by ${row.by}` : ''}
                        <span className="md:hidden">, {row.accountName}</span>
                      </span>
                      {row.againCount > 0 && row.lastAgainAt ? (
                        <span className="block text-xs text-fg-muted" data-testid="bank-import-again">
                          Brought in again {row.againCount === 1 ? 'once' : `${row.againCount} times`}, last
                          on {formatIsoDate(row.lastAgainAt.slice(0, 10))}. Nothing new was added.
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-md:hidden">{row.accountName}</TableCell>
                    <TableCell numeric>{row.added}</TableCell>
                    <TableCell numeric className="max-md:hidden">
                      {row.alreadyIn}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        ) : null}
        {data.transfers.length > 0 ? (
          <Panel title="Transfers between your accounts" bodyClassName="p-0">
            <div id="transfers" />
            <Table aria-label="Transfers between your accounts" data-testid="bank-transfers">
              <TableHead>
                <tr>
                  <TableHeaderCell>Transfer</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                  <TableHeaderCell className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {data.transfers.map((row) => (
                  <TableRow key={row.id} className={row.voided ? 'opacity-60' : undefined}>
                    <TableCell>
                      <span className="font-medium text-fg">
                        {row.fromName} to {row.toName}
                      </span>
                      <span className="block text-xs text-fg-muted">
                        {formatIsoDate(row.date)}
                        {row.memo ? `, ${row.memo}` : ''}
                        {row.voided
                          ? `, void: ${row.voidReason ?? ''}`
                          : row.matched
                            ? ', matched to the bank'
                            : ''}
                      </span>
                    </TableCell>
                    <TableCell numeric>{formatCents(row.amountCents)}</TableCell>
                    <TableCell className="text-right">
                      {!row.voided && !row.matched && canMatch ? (
                        <VoidTransferButton
                          id={row.id}
                          label={`${row.fromName} to ${row.toName}, ${formatCents(row.amountCents)}`}
                        />
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        ) : null}
        <p className="text-xs text-fg-muted">
          Ledger reads statements you bring in; it never connects to your bank or moves money. Lines still
          waiting are listed in the{' '}
          <Link href={routes.report('unmatched-bank')} className="underline">
            unmatched bank lines report
          </Link>
          .
        </p>
      </div>
    </Page>
  );
}

/** Why In Ledger and Last statement differ, in plain words, one reason per line. */
function GapWords({
  gap,
  end,
}: {
  readonly gap: NonNullable<BankAccountSummary['statementGap']>;
  readonly end: string;
}) {
  const zero = BigInt(0);
  const signed = (cents: string) =>
    `${BigInt(cents) > zero ? '+' : '-'}${formatCents(BigInt(cents) < zero ? -BigInt(cents) : BigInt(cents))}`;
  const parts = [
    { cents: gap.afterCents, words: `Records in Ledger dated after ${formatIsoDate(end)}` },
    {
      cents: gap.notClearedCents,
      words: `Checks and deposits in Ledger the bank had not shown by ${formatIsoDate(end)}`,
    },
    { cents: gap.bankOnlyCents, words: 'Lines on the statement that are not in Ledger yet' },
    { cents: gap.otherCents, words: 'Not explained yet. Reconcile to find it' },
  ].filter((part) => BigInt(part.cents) !== zero);
  if (parts.length === 0) return null;
  return (
    <details className="rounded-lg bg-muted px-3 py-2 text-xs text-fg-secondary" data-testid="bank-gap">
      <summary className="cursor-pointer font-medium text-fg">
        Why Ledger and the statement differ by{' '}
        {formatCents(BigInt(gap.totalCents) < zero ? -BigInt(gap.totalCents) : BigInt(gap.totalCents))}
      </summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {parts.map((part) => (
          <li key={part.words} className="flex justify-between gap-3">
            <span>{part.words}</span>
            <span
              className={`shrink-0 tabular-nums ${part.words.startsWith('Not explained') ? 'text-warning-text' : ''}`}
            >
              {signed(part.cents)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function AccountCard({
  account,
  canMatch,
}: {
  readonly account: BankAccountSummary;
  readonly canMatch: boolean;
}) {
  const Icon = account.kind === 'card' ? CreditCard : Landmark;
  return (
    <section
      className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs"
      data-testid="bank-account-card"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-fg-secondary">
            <Icon aria-hidden className="size-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-fg">
              <Link href={routes.bankAccount(account.id)} className="hover:underline">
                {account.name}
              </Link>
            </h2>
            <p className="text-xs text-fg-muted">
              {account.kind === 'card' ? 'Card' : 'Bank account'} {account.number}
              {account.last4 ? `, ending ${account.last4}` : ''}
            </p>
          </div>
        </div>
        {account.unmatched > 0 ? (
          <Badge tone="warning">{account.unmatched} to match</Badge>
        ) : account.lines > 0 ? (
          <Badge tone="success">All matched</Badge>
        ) : (
          <Badge tone="neutral">No statement yet</Badge>
        )}
      </header>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-fg-muted">In Ledger</dt>
          <dd className="text-lg font-semibold tabular-nums text-fg" data-testid="bank-ledger-balance">
            {formatCents(account.ledgerBalanceCents)}
          </dd>
          <dd className="text-xs text-fg-muted">{balanceWords(account.kind, account.ledgerBalanceCents)}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Last statement</dt>
          {account.lastStatement ? (
            <>
              <dd className="text-lg font-semibold tabular-nums text-fg">
                {formatCents(account.lastStatement.balanceCents)}
              </dd>
              <dd className="text-xs text-fg-muted">on {formatIsoDate(account.lastStatement.date)}</dd>
            </>
          ) : (
            <dd className="text-sm text-fg-secondary">
              {account.lines > 0 ? 'The file had no ending balance' : 'None yet'}
            </dd>
          )}
        </div>
      </dl>
      {account.statementGap && account.lastStatement ? (
        <GapWords gap={account.statementGap} end={account.lastStatement.date} />
      ) : null}
      <p className="text-xs text-fg-muted">
        {account.reconciledTo
          ? `Reconciled to ${formatIsoDate(account.reconciledTo)}.`
          : 'Not reconciled yet.'}{' '}
        {account.lastMatchedOn ? `Matched through ${formatIsoDate(account.lastMatchedOn)}.` : ''}
      </p>
      <div className="mt-auto flex flex-wrap gap-2">
        {account.unmatched > 0 ? (
          <ButtonLink
            href={routes.bankAccount(account.id, 'to_match')}
            icon={<ArrowRight aria-hidden className="size-4" />}
            testId="bank-match-lines"
          >
            Match {account.unmatched} {account.unmatched === 1 ? 'line' : 'lines'}
          </ButtonLink>
        ) : (
          <ButtonLink href={routes.bankAccount(account.id)} variant="secondary">
            See lines
          </ButtonLink>
        )}
        {account.lines > 0 ? (
          <ButtonLink
            href={routes.reconcile(account.id)}
            variant="secondary"
            icon={<Scale aria-hidden className="size-4" />}
          >
            Reconcile
          </ButtonLink>
        ) : null}
        {canMatch ? (
          <AccountDetailsButton
            account={{
              id: account.id,
              name: account.name,
              kind: account.kind,
              last4: account.last4,
              openingBalanceCents: account.openingBalanceCents,
              openingDate: account.openingDate,
            }}
          />
        ) : null}
      </div>
    </section>
  );
}
