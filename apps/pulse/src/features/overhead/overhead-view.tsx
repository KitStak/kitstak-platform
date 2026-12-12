'use client';
/**
 * Overhead (docs/integration/OVERHEAD.md): what it costs to keep the doors open each month, by
 * category, how much of it the hourly rates covered, the overhead per hour against what the last 3
 * months suggest, time not on a job, repeating costs, and the company costs of one month.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Building2, Lock, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { ScrollX } from '@/components/ui/scroll-x';
import { ButtonLink } from '@/components/pulse/button-link';
import { Teach } from '@/components/pulse/teach';
import { How } from '@/features/calculator/how';
import { CostLedger } from '@/features/costs/cost-ledger';
import { useShell } from '@/features/shell/shell-context';
import { formatHours, formatMoneyPerHour, formatPercentBp } from '@/lib/format';
import { useOverhead } from '@/lib/hooks/use-data';
import { routes } from '@/lib/routes';
import type { OverheadDTO, OverheadMonthDTO } from '@/lib/types';
import {
  categoryLabel,
  money,
  monthLabel,
  monthShort,
  monthWord,
  notOnJobShareBp,
  sourceSentence,
} from './overhead-format';
import { RecurringPanel } from './recurring-panel';

interface Site {
  readonly id: string;
  readonly name: string;
}

const LINK =
  'rounded-sm font-medium text-primary-text underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

export function OverheadView({
  initial,
  initialMonth,
  sites,
}: {
  readonly initial: OverheadDTO;
  readonly initialMonth: string | null;
  readonly sites: readonly Site[];
}) {
  const router = useRouter();
  const shell = useShell();
  const queryClient = useQueryClient();
  const query = useOverhead({}, { initialData: initial });
  const data = query.data ?? initial;
  const current = data.months[0]?.month ?? `${data.today.slice(0, 7)}-01`;
  const [month, setMonth] = useState(initialMonth ?? current);
  const picked = data.months.find((item) => item.month === month) ?? data.months[0];
  const hidden = data.moneyHidden;
  const canManage = shell.can('cost:manage');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['profit', 'overhead'] });

  const pick = (next: string) => {
    setMonth(next);
    router.replace(next === current ? routes.overhead() : routes.overhead(next), { scroll: false });
    document.getElementById('overhead-month-costs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const empty = !data.hasCompanyCosts && data.recurring.length === 0;

  return (
    <div className="flex flex-col gap-5" data-testid="overhead">
      {query.isError ? (
        <p
          role="alert"
          className="rounded-lg border border-border-subtle bg-danger-subtle px-3 py-2 text-sm text-danger-text"
        >
          We could not refresh the numbers. You are looking at the last ones we loaded.
        </p>
      ) : null}

      {empty ? (
        <section className="rounded-xl border border-border-subtle bg-panel shadow-xs">
          <Teach
            icon={Building2}
            title="No company costs yet"
            why="Overhead is what it costs to keep the doors open: rent, utilities, insurance, equipment and salaried staff. No single job carries it, so your hourly rates have to. Type these costs in and Pulse shows, month by month, whether your rates covered them."
            points={[
              'Company costs by month and category, with a 3 month average',
              'Overhead your hourly rate did not cover, each month',
              'The overhead per hour your rates should carry',
              'Rent and other repeating costs added for you each month',
            ]}
            actions={
              canManage ? (
                <ButtonLink href="#overhead-month-costs">Type a company cost</ButtonLink>
              ) : (
                <ButtonLink href={routes.home()} variant="secondary">
                  Back to Home
                </ButtonLink>
              )
            }
            footnote={
              !canManage
                ? 'A manager types in the company costs. You will see them here.'
                : data.ledgerConnected
                  ? 'Start with rent. Add it as a recurring bill in KitStak Ledger and it comes here every month.'
                  : 'Start with rent. Add it as a repeating cost below and you never type it again.'
            }
            testId="overhead-empty"
          />
        </section>
      ) : (
        <>
          <Headline data={data} hidden={hidden} />
          <ThingsToFix data={data} hidden={hidden} onPick={pick} />
          <CategoryTable data={data} hidden={hidden} picked={picked?.month ?? current} onPick={pick} />
          <div className="grid gap-5 xl:grid-cols-2">
            <CoveredTable data={data} hidden={hidden} />
            <NotOnJobTable data={data} hidden={hidden} />
          </div>
        </>
      )}

      <RecurringPanel data={data} sites={sites} canManage={canManage} onChanged={refresh} />

      {picked ? (
        <section
          id="overhead-month-costs"
          aria-labelledby="overhead-month-costs-title"
          className="flex scroll-mt-4 flex-col gap-2"
          data-testid="overhead-month-costs"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="overhead-month-costs-title" className="text-md font-semibold text-fg">
              Company costs in {monthLabel(picked.month)}
            </h2>
            {picked.locked ? (
              <p className="flex items-center gap-1 text-sm text-fg-secondary">
                <Lock aria-hidden className="size-3.5" /> This month is closed, so its costs are locked.{' '}
                <Link href={routes.settingsClose()} className={LINK}>
                  Month close
                </Link>
              </p>
            ) : (
              <p className="text-sm text-fg-muted">Pick a month in the table above to see its costs.</p>
            )}
          </div>
          <CostLedger
            key={picked.month}
            scope="company"
            today={data.today}
            from={picked.from}
            to={picked.to}
            title={`Company costs, ${monthLabel(picked.month)}`}
          />
        </section>
      ) : null}

      <HowWeGotThis data={data} />
    </div>
  );
}

/* ------------------------------------------------------------------ headline */

function Headline({ data, hidden }: { readonly data: OverheadDTO; readonly hidden: boolean }) {
  const per = data.overheadPerHour;
  const averageWords = data.averageMonths.map(monthWord).reverse().join(', ');
  const gap =
    per.currentCents !== null && per.suggestedCents !== null ? per.suggestedCents - per.currentCents : null;
  const rateWords =
    per.source === 'class'
      ? `the ${per.className ?? 'default'} labor class`
      : per.source === 'default'
        ? 'your workspace default'
        : null;
  return (
    <section
      aria-label="Overhead at a glance"
      className="grid gap-3 md:grid-cols-3"
      data-testid="overhead-headline"
    >
      <Tile
        label="Average month"
        value={money(data.averageCents, hidden)}
        sub={`${averageWords}, the last 3 full months`}
        testId="overhead-average"
      >
        <How
          title="The average month"
          formula="All company costs dated in the last 3 full months, added up and divided by 3. This month is left out because it is not over."
          lines={[
            ...data.averageMonths.map((item, index) => ({
              label: monthLabel(item),
              value: money(data.months.find((row) => row.month === item)?.companyCostCents ?? 0, hidden),
              op: index === 0 ? ('start' as const) : ('plus' as const),
            })),
            { label: 'divided by 3', value: money(data.averageCents, hidden), op: 'total' },
          ]}
          align="start"
        />
      </Tile>
      <Tile
        label="Last 12 months and this month"
        value={money(data.totalCents, hidden)}
        sub="Every company cost on this page"
        testId="overhead-total"
      />
      <Tile
        label="Overhead per hour"
        value={
          per.currentCents === null ? 'Not set' : hidden ? 'Hidden' : formatMoneyPerHour(per.currentCents)
        }
        sub={
          per.suggestedCents === null ? (
            'The suggestion needs company costs and hours on jobs in the last 3 months.'
          ) : (
            <>
              The last 3 months suggest{' '}
              <span className="font-medium text-fg tabular-nums">
                {hidden ? 'Hidden' : formatMoneyPerHour(per.suggestedCents)}
              </span>
              {gap !== null && gap > 0 ? (
                <span className="text-danger-text">
                  , {formatMoneyPerHour(gap)} more than your rate carries
                </span>
              ) : gap !== null && gap < 0 ? (
                <span className="text-success-text">, your rate carries enough</span>
              ) : null}
            </>
          )
        }
        testId="overhead-per-hour"
        footer={
          <Link href={routes.labor('rates')} className={LINK} data-testid="overhead-rates-link">
            Change it in Labor rates
          </Link>
        }
      >
        <How
          title="Overhead per hour"
          formula={`Now is the overhead part of the hourly rate of ${rateWords ?? 'your default labor class'} today. Suggested is the company costs of the last 3 full months divided by the hours on jobs in those months, so every hour on a job carries its share.`}
          lines={[
            {
              label: 'Company costs, last 3 full months',
              value: money(per.basisCompanyCostCents, hidden),
              op: 'start',
            },
            {
              label: 'hours on jobs in those months',
              value: formatHours(per.basisDirectHours),
              op: 'divide',
            },
            {
              label: 'Suggested overhead per hour',
              value: per.suggestedCents === null ? 'No numbers yet' : formatMoneyPerHour(per.suggestedCents),
              op: 'total',
            },
            {
              label: 'Overhead per hour in your rate now',
              value: per.currentCents === null ? 'Not set' : formatMoneyPerHour(per.currentCents),
              op: 'note',
            },
          ]}
          warnings={
            per.source === 'none' ? ['No hourly rate has an overhead part yet. Set one in Labor rates.'] : []
          }
          align="end"
        />
      </Tile>
    </section>
  );
}

function Tile({
  label,
  value,
  sub,
  footer,
  children,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly sub?: ReactNode;
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
  readonly testId: string;
}) {
  return (
    <div
      className="flex flex-col gap-1 rounded-xl border border-border-subtle bg-panel p-4 shadow-xs"
      data-testid={testId}
    >
      <p className="flex h-6 items-center gap-1 text-xs text-fg-muted">
        {label}
        {children}
      </p>
      <p
        className="text-2xl font-semibold tracking-tight text-fg tabular-nums"
        data-testid={`${testId}-value`}
      >
        {value}
      </p>
      {sub ? <p className="text-xs text-fg-secondary">{sub}</p> : null}
      {footer ? <p className="mt-auto pt-1 text-sm">{footer}</p> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ things to fix */

function ThingsToFix({
  data,
  hidden,
  onPick,
}: {
  readonly data: OverheadDTO;
  readonly hidden: boolean;
  readonly onPick: (month: string) => void;
}) {
  if (data.duplicates.length === 0) return null;
  return (
    <section
      aria-labelledby="overhead-fix"
      className="flex flex-col gap-2 rounded-xl border border-warning-subtle bg-warning-subtle/40 p-4"
      data-testid="overhead-fix"
    >
      <h2 id="overhead-fix" className="flex items-center gap-2 text-md font-semibold text-fg">
        <TriangleAlert aria-hidden className="size-4 text-warning-text" />
        Things to fix
      </h2>
      <p className="text-sm text-fg-secondary">
        These months have a cost typed in Pulse and one sent by Ledger in the same category. If they are the
        same bill, it counts twice. Delete the typed one.
      </p>
      <ul className="flex flex-col divide-y divide-border-subtle">
        {data.duplicates.map((row) => (
          <li
            key={`${row.month}-${row.category}`}
            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            data-testid="overhead-duplicate"
          >
            <span className="text-fg">
              <span className="font-medium">{categoryLabel(row.category)}</span> in {monthLabel(row.month)}:{' '}
              {money(row.typedCents, hidden)} typed in Pulse, {money(row.ledgerCents, hidden)} from Ledger
            </span>
            <Button variant="secondary" size="sm" onClick={() => onPick(row.month)}>
              Check {monthWord(row.month)}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ by category and month */

function CategoryTable({
  data,
  hidden,
  picked,
  onPick,
}: {
  readonly data: OverheadDTO;
  readonly hidden: boolean;
  readonly picked: string;
  readonly onPick: (month: string) => void;
}) {
  const months = [...data.months].reverse();
  const cell = (cents: number | null) =>
    cents === null ? (hidden ? 'Hidden' : '') : cents === 0 ? '' : money(cents, hidden);
  return (
    <section aria-labelledby="overhead-by-month" className="flex flex-col gap-2" data-testid="overhead-table">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="overhead-by-month" className="text-md font-semibold text-fg">
          Company costs by month
        </h2>
        <p className="text-xs text-fg-muted">Pick a month to see and change its costs.</p>
      </div>
      <ScrollX
        label="Company costs by month"
        className="rounded-xl border border-border-subtle bg-panel shadow-xs"
      >
        <table className="w-full min-w-[960px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border-subtle text-xs text-fg-muted">
              <th scope="col" className="sticky left-0 bg-panel px-3 py-2 text-left font-medium">
                Category
              </th>
              {months.map((item) => (
                <th
                  key={item.month}
                  scope="col"
                  className={cn(
                    'px-2 py-1 text-right font-medium',
                    item.month === picked && 'bg-primary-subtle',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onPick(item.month)}
                    aria-pressed={item.month === picked}
                    className="inline-flex items-center gap-1 rounded-sm px-1 py-1 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                    data-testid={`overhead-month-${item.month.slice(0, 7)}`}
                  >
                    {item.locked ? <Lock aria-label="Closed" className="size-3" /> : null}
                    {monthShort(item.month)}
                    {item.isCurrent ? <span className="sr-only"> so far</span> : null}
                  </button>
                </th>
              ))}
              <th scope="col" className="px-3 py-2 text-right font-medium">
                3 month average
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {data.categories.map((row) => (
              <tr
                key={row.category}
                className="border-b border-border-subtle"
                data-testid={`overhead-row-${row.category}`}
              >
                <th
                  scope="row"
                  className="sticky left-0 bg-panel px-3 py-2 text-left font-medium text-fg"
                  title={sourceSentence(row.sources) ?? undefined}
                >
                  {categoryLabel(row.category)}
                </th>
                {months.map((item) => (
                  <td
                    key={item.month}
                    className={cn(
                      'px-3 py-2 text-right tabular-nums text-fg-secondary',
                      item.month === picked && 'bg-primary-subtle/50',
                    )}
                  >
                    {cell(item.cells[row.category].cents)}
                  </td>
                ))}
                <td className="px-3 py-2 text-right font-medium tabular-nums text-fg">
                  {cell(row.averageCents)}
                </td>
                <td className="px-3 py-2 text-right font-medium tabular-nums text-fg">
                  {cell(row.totalCents)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold text-fg">
              <th scope="row" className="sticky left-0 bg-panel px-3 py-2 text-left">
                All company costs
              </th>
              {months.map((item) => (
                <td
                  key={item.month}
                  className={cn(
                    'px-3 py-2 text-right tabular-nums',
                    item.month === picked && 'bg-primary-subtle/50',
                  )}
                  data-testid={`overhead-total-${item.month.slice(0, 7)}`}
                >
                  {money(item.companyCostCents, hidden, '')}
                </td>
              ))}
              <td className="px-3 py-2 text-right tabular-nums">{money(data.averageCents, hidden, '')}</td>
              <td className="px-3 py-2 text-right tabular-nums">{money(data.totalCents, hidden, '')}</td>
            </tr>
          </tfoot>
        </table>
      </ScrollX>
    </section>
  );
}

/* ------------------------------------------------------------------ covered or not */

function CoveredTable({ data, hidden }: { readonly data: OverheadDTO; readonly hidden: boolean }) {
  return (
    <section
      aria-labelledby="overhead-covered"
      className="flex flex-col gap-2"
      data-testid="overhead-covered"
    >
      <h2 id="overhead-covered" className="text-md font-semibold text-fg">
        Did your hourly rate cover it?
      </h2>
      <p className="text-sm text-fg-secondary">
        Each hour on a job carries some overhead inside its rate. When the company costs of a month are more
        than that, the rest is overhead your hourly rate did not cover.
      </p>
      <div className="overflow-hidden rounded-xl border border-border-subtle bg-panel shadow-xs">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border-subtle text-xs text-fg-muted">
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Month
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Company costs
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Your rate covered
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Overhead your hourly rate did not cover
              </th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((item) => (
              <CoveredRow key={item.month} item={item} hidden={hidden} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CoveredRow({ item, hidden }: { readonly item: OverheadMonthDTO; readonly hidden: boolean }) {
  const gap = item.overheadGapCents;
  return (
    <tr
      className="border-b border-border-subtle last:border-b-0"
      data-testid={`overhead-covered-${item.month.slice(0, 7)}`}
    >
      <th scope="row" className="px-3 py-2 text-left font-medium text-fg">
        {monthLabel(item.month)}
        {item.isCurrent ? <span className="font-normal text-fg-muted"> so far</span> : null}
      </th>
      <td className="px-3 py-2 text-right tabular-nums text-fg-secondary">
        {item.hasCompanyCosts ? money(item.companyCostCents, hidden) : 'None'}
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-fg-secondary">
        {money(item.overheadAbsorbedCents, hidden, '')}
      </td>
      <td
        className={cn(
          'px-3 py-2 text-right font-medium tabular-nums',
          gap !== null && gap > 0
            ? 'text-danger-text'
            : gap !== null && gap < 0
              ? 'text-success-text'
              : 'text-fg-muted',
        )}
      >
        {gap === null
          ? hidden
            ? 'Hidden'
            : 'No company costs'
          : gap < 0
            ? `Covered, ${money(-gap, hidden)} to spare`
            : money(gap, hidden)}
      </td>
    </tr>
  );
}

/* ------------------------------------------------------------------ time not on a job */

function NotOnJobTable({ data, hidden }: { readonly data: OverheadDTO; readonly hidden: boolean }) {
  return (
    <section
      aria-labelledby="overhead-not-on-job"
      className="flex flex-col gap-2"
      data-testid="overhead-not-on-job"
    >
      <h2 id="overhead-not-on-job" className="text-md font-semibold text-fg">
        Time not on a job
      </h2>
      <p className="text-sm text-fg-secondary">
        Paid hours spent on cleaning, training or waiting for work. No job pays for them, so they act like
        overhead too.{' '}
        <Link href={routes.labor('time')} className={LINK}>
          See them in Labor
        </Link>
      </p>
      <div className="overflow-hidden rounded-xl border border-border-subtle bg-panel shadow-xs">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-border-subtle text-xs text-fg-muted">
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Month
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Hours on jobs
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Hours not on a job
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Share
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                What it cost
              </th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((item) => {
              const share = notOnJobShareBp(item.directHours, item.indirectHours);
              return (
                <tr
                  key={item.month}
                  className="border-b border-border-subtle last:border-b-0"
                  data-testid={`overhead-hours-${item.month.slice(0, 7)}`}
                >
                  <th scope="row" className="px-3 py-2 text-left font-medium text-fg">
                    {monthLabel(item.month)}
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums text-fg-secondary">
                    {formatHours(item.directHours)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-fg-secondary">
                    {formatHours(item.indirectHours)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-fg-secondary">
                    {share === null ? '' : formatPercentBp(share, { digits: 0 })}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-fg">
                    {Number(item.indirectHours) > 0 ? money(item.indirectCents, hidden, '') : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ how we got this */

function HowWeGotThis({ data }: { readonly data: OverheadDTO }) {
  return (
    <details
      className="group rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs"
      data-testid="overhead-how"
    >
      <summary className="cursor-pointer text-sm font-semibold text-fg focus-visible:outline-2 focus-visible:outline-focus">
        How we got this
      </summary>
      <div className="mt-3 flex max-w-3xl flex-col gap-2.5 text-sm text-fg-secondary">
        <p>
          Company costs are costs for the whole company rather than one job: rent, utilities, equipment,
          salaried staff, insurance and other. A company cost typed under another kind, like supplies, counts
          under Other here.
        </p>
        <p>
          Each month adds up every company cost dated in it, whether it was typed in, imported, made by a
          repeating cost{data.ledgerConnected ? ', or sent by KitStak Ledger' : ''}. This month is only the
          days so far.
        </p>
        <p>
          The 3 month average and the suggested overhead per hour use the last 3 full months. The suggestion
          is their company costs divided by their hours on jobs.
        </p>
        <p>
          What your rate covered is the overhead part of the hourly rate, times the hours on jobs that month.
          Overhead your hourly rate did not cover is the company costs less that. A month with no company
          costs shows none, because Pulse then trusts the overhead inside your rates.
        </p>
        <p className="rounded-lg bg-sunken px-3 py-2 text-fg" data-testid="overhead-how-salaried">
          Put each salaried person in one place only. If their pay is a company cost here under Salaried
          staff, do not also put them in a labor class whose wage goes into a job rate, or their pay counts
          twice.
        </p>
        <p>
          A repeating cost makes one company cost a month, on its day. It never makes one for a closed month,
          never one dated after today, and never one for a month before KitStak Ledger stopped making them. In
          the month Ledger stopped, it makes one only when Ledger has not already counted that kind of cost
          there.
          {data.ledgerConnected
            ? ' With Ledger connected, Ledger makes them from its recurring bills instead.'
            : ''}
        </p>
      </div>
    </details>
  );
}
