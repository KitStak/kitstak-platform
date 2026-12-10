import 'server-only';
import { notFound } from 'next/navigation';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { Badge, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { reconcileView } from '@/server/domain/bank-reads';
import { isDomainError } from '@/server/errors';
import { ledgerPage } from '@/server/page';
import { formatIsoDate, isIsoDate } from '@/lib/dates';
import { formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { ReconcileForm, ReopenButton } from './reconcile-form';

/** `/bank/[accountId]/reconcile` (SPEC 6): statement end date and balance; cleared balance; difference; finish when 0. Past reconciliations. */
export async function ReconcilePage({
  id,
  endDate,
  endBalance,
}: {
  readonly id: string;
  readonly endDate?: string;
  readonly endBalance?: string;
}) {
  const page = await ledgerPage(`/bank/${id}/reconcile`, 'bank');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Reconcile" role={page.access.role} />;
  const typedBalance = endBalance ? parseMoney(endBalance) : null;
  let data;
  try {
    data = await reconcileView(page.ctx, id, {
      endDate: endDate && isIsoDate(endDate) ? endDate : null,
      endBalanceCents: typedBalance,
    });
  } catch (error) {
    if (isDomainError(error) && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const { account } = data;
  return (
    <Page
      title={`Reconcile ${account.name}`}
      breadcrumbs={[
        { label: 'Bank', href: routes.bank() },
        { label: account.name, href: routes.bankAccount(account.id) },
        { label: 'Reconcile' },
      ]}
      subtitle="Type the end date and balance from your statement. Finish when both checks are $0.00."
      actions={
        <ButtonLink href={routes.bankAccount(account.id)} variant="secondary">
          Back to the lines
        </ButtonLink>
      }
    >
      <div className="flex flex-col gap-5">
        <ReconcileForm
          view={{
            accountId: account.id,
            kind: account.kind,
            endDate: data.endDate,
            endBalanceCents: data.endBalanceCents,
            source: data.source,
            figures: data.figures,
            openingDate: account.openingDate,
            reconciledTo: data.reconciledTo,
          }}
          canFinish={page.can('bank:reconcile')}
        />
        {data.past.length > 0 ? (
          <Panel title="Past reconciliations" bodyClassName="p-0">
            <Table aria-label="Past reconciliations" data-testid="reconcile-history">
              <TableHead>
                <tr>
                  <TableHeaderCell>Statement</TableHeaderCell>
                  <TableHeaderCell className="max-md:hidden">Status</TableHeaderCell>
                  <TableHeaderCell numeric>Ending balance</TableHeaderCell>
                  <TableHeaderCell className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {data.past.map((row, index) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <span className="font-medium text-fg">To {formatIsoDate(row.endDate)}</span>
                      <span className="block text-xs text-fg-muted">
                        {row.status === 'finished'
                          ? `${row.lines} lines, finished${row.finishedBy ? ` by ${row.finishedBy}` : ''}${row.finishedAt ? ` on ${formatIsoDate(row.finishedAt.slice(0, 10))}` : ''}`
                          : row.reopenReason
                            ? `Reopened: ${row.reopenReason}`
                            : 'Saved, not finished'}
                      </span>
                      <span className="md:hidden">
                        {row.status === 'finished' ? (
                          <Badge tone="success">Finished</Badge>
                        ) : (
                          <Badge tone="warning">In progress</Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      {row.status === 'finished' ? (
                        <Badge tone="success">Finished</Badge>
                      ) : (
                        <Badge tone="warning">In progress</Badge>
                      )}
                    </TableCell>
                    <TableCell numeric>{formatCents(row.endBalanceCents)}</TableCell>
                    <TableCell className="text-right">
                      {row.status === 'finished' &&
                      index === data.past.findIndex((other) => other.status === 'finished') &&
                      page.can('period:close') ? (
                        <ReopenButton id={row.id} endDate={row.endDate} />
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        ) : null}
      </div>
    </Page>
  );
}
