import 'server-only';
/**
 * `/bills/recurring` and `/bills/recurring/[id]` (docs/integration/OVERHEAD.md 4): the bills that
 * come every month, like rent. Each run makes a draft bill for someone to check and approve.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Plus } from 'lucide-react';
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
import { billFormData } from '@/server/domain/bill-reads';
import { getRecurringBill, listRecurringBills } from '@/server/domain/recurring-bills';
import { ledgerPage } from '@/server/page';
import { cadenceWords } from '@/lib/calc/recurring';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import type { BillStatus } from '@/lib/ledger-enums';
import { BillStatusBadge } from './bill-status';
import {
  RecurringBillEditor,
  RunRecurringBillsButton,
  type RecurringBillInitial,
} from './recurring-bill-editor';

const DRAFT_WORDS =
  'Each run makes a draft bill for someone to check and approve. It never approves, pays or sends anything on its own.';

/** `/bills/recurring`: the templates with their next run date and what they come to in a month. */
export async function RecurringBillsListPage() {
  const page = await ledgerPage('/bills/recurring', 'bills');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Recurring bills" role={page.access.role} />;
  if (!page.can('ap:read') && !page.can('bill:enter'))
    return <PageBlocked title="Recurring bills" role={page.access.role} />;
  const rows = await listRecurringBills(page.ctx);
  const canEnter = page.can('bill:enter');
  return (
    <Page
      title="Recurring bills"
      subtitle={`Bills that come on a schedule, like rent or insurance. ${DRAFT_WORDS}`}
      actions={
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={routes.bills()} variant="secondary">
            All bills
          </ButtonLink>
          {canEnter ? <RunRecurringBillsButton /> : null}
          {canEnter ? (
            <ButtonLink
              href={routes.recurringBill('new')}
              icon={<Plus aria-hidden className="size-4" />}
              testId="new-recurring-bill"
            >
              New recurring bill
            </ButtonLink>
          ) : null}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No recurring bills yet"
          description={`Add the rent, insurance or any bill that comes on a schedule. ${DRAFT_WORDS}`}
          illustration="board"
        />
      ) : (
        <Panel bodyClassName="p-0">
          <Table aria-label="Recurring bills" data-testid="recurring-bills-table">
            <TableHead>
              <tr>
                <TableHeaderCell>Name</TableHeaderCell>
                <TableHeaderCell>Vendor</TableHeaderCell>
                <TableHeaderCell className="max-md:hidden">How often</TableHeaderCell>
                <TableHeaderCell>Next run</TableHeaderCell>
                <TableHeaderCell numeric>Each time</TableHeaderCell>
                <TableHeaderCell numeric className="max-md:hidden">
                  A month
                </TableHeaderCell>
                <TableHeaderCell numeric className="max-md:hidden">
                  Made so far
                </TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} data-testid="recurring-bill-row">
                  <TableCell>
                    <Link href={routes.recurringBill(row.id)} className="font-medium text-fg hover:underline">
                      {row.name}
                    </Link>
                    {!row.active ? <Badge className="ml-2">Paused</Badge> : null}
                  </TableCell>
                  <TableCell>{row.vendorName}</TableCell>
                  <TableCell className="max-md:hidden">{cadenceWords(row)}</TableCell>
                  <TableCell className="tabular-nums">
                    {row.ended ? 'Ended' : formatIsoDate(row.nextRunDate)}
                  </TableCell>
                  <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
                  <TableCell numeric className="max-md:hidden">
                    {formatCents(row.monthlyCents)}
                  </TableCell>
                  <TableCell numeric className="max-md:hidden">
                    {row.billsMade}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Page>
  );
}

/** `/bills/recurring/[id]` and `/bills/recurring/new`: the template editor and the drafts it made. */
export async function RecurringBillPage({ id }: { readonly id: string }) {
  const page = await ledgerPage(`/bills/recurring/${id}`, 'bills');
  if (page.locked) return null;
  if (page.blocked) return <PageBlocked title="Recurring bill" role={page.access.role} />;
  const canEnter = page.can('bill:enter');
  const isNew = id === 'new';
  if ((isNew && !canEnter) || (!canEnter && !page.can('ap:read')))
    return <PageBlocked title="Recurring bill" role={page.access.role} />;
  const [data, template] = await Promise.all([
    canEnter ? billFormData(page.ctx) : Promise.resolve(null),
    isNew ? Promise.resolve(null) : getRecurringBill(page.ctx, id),
  ]);
  if (!isNew && !template) notFound();
  const initial: RecurringBillInitial | null = !data
    ? null
    : template
      ? {
          id: template.id,
          version: template.version,
          name: template.name,
          vendorId: template.vendorId,
          cadence: template.cadence,
          weekday: template.weekday,
          dayOfMonth: template.dayOfMonth,
          lastDay: template.lastDay,
          monthOfQuarter: template.monthOfQuarter,
          // A paused one whose next run is past starts again from today, as resuming it does.
          startDate:
            !template.active && template.nextRunDate < data.today ? data.today : template.nextRunDate,
          endDate: template.endDate,
          termsId: template.termsId,
          memo: template.memo ?? '',
          active: template.active,
          lines: template.lines.map((line) => ({
            description: line.description,
            accountId: line.accountId,
            amount: centsText(line.amountCents),
          })),
        }
      : {
          id: null,
          version: null,
          name: '',
          vendorId: null,
          cadence: 'monthly',
          weekday: 1,
          dayOfMonth: 1,
          lastDay: false,
          monthOfQuarter: 1,
          startDate: data.today,
          endDate: null,
          termsId: null,
          memo: '',
          active: true,
          lines: [],
        };
  return (
    <Page
      title={template ? template.name : 'New recurring bill'}
      subtitle={
        template
          ? `${cadenceWords(template)}. ${template.ended ? 'Ended.' : `Next draft on ${formatIsoDate(template.nextRunDate)}.`}${template.active ? '' : ' Paused.'} ${DRAFT_WORDS}`
          : `Pick the vendor, how often it comes and what it is for. ${DRAFT_WORDS}`
      }
    >
      {initial && data ? (
        <RecurringBillEditor initial={initial} data={data} />
      ) : (
        <p className="text-sm text-fg-secondary">Only people who enter bills can change a recurring bill.</p>
      )}
      {template ? (
        <Panel title="Bills it made" className="mt-4">
          {template.bills.length === 0 ? (
            <p className="text-sm text-fg-secondary">
              {template.ended
                ? 'None.'
                : `None yet. The first draft is made on ${formatIsoDate(template.nextRunDate)}.`}
            </p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm" data-testid="recurring-bill-drafts">
              {template.bills.map((bill) => (
                <li key={bill.id} className="flex flex-wrap items-center justify-between gap-3">
                  <Link href={`/bills/${encodeURIComponent(bill.number ?? bill.id)}`} className="underline">
                    {bill.number ?? 'Draft bill'} for {formatIsoDate(bill.billDate)}
                  </Link>
                  <span className="flex items-center gap-2 tabular-nums">
                    {formatCents(bill.totalCents)}{' '}
                    <BillStatusBadge kind="bill" status={bill.status as BillStatus} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : null}
    </Page>
  );
}

/** Cents as typed text ("2500.00") for the amount box. */
function centsText(cents: string): string {
  const value = BigInt(cents);
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const whole = abs / BigInt(100);
  const part = (abs % BigInt(100)).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${part}`;
}
