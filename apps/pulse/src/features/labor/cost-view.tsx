'use client';
/** Labor, Cost: what labor adds up to by labor class, job type and client, and the overtime share. */
import { useMemo } from 'react';
import { Download, Info, RefreshCw, Users } from 'lucide-react';
import {
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@/components/ui';
import { BarChart } from '@/components/charts/cartesian';
import { StatRow, StatTile } from '@kitstak/ui/dashboard';
import { statValue } from '@/components/charts/stats';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/pulse/button-link';
import { ExplainStatic } from '@/components/pulse/explain';
import { Teach } from '@/components/pulse/teach';
import { downloadCsv } from '@/features/profit/csv-download';
import { SavedViewsBar } from '@/features/views/saved-views-bar';
import { rawCell } from '@/lib/csv/write';
import {
  formatHours,
  formatMoney,
  formatMoneyPerHour,
  formatMoneyPlain,
  formatPercentBp,
} from '@/lib/format';
import { useLaborSummary, useProfit } from '@/lib/hooks/use-data';
import { centsToNumber, perHourCents, ratioBp, sumCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import type { ProfitRowDTO, SiteDTO } from '@/lib/types';
import { RangeBar, useRange } from './range-bar';
import { cn } from '@/components/ui/cn';

const perHour = (cents: number | null, hours: string | number): number | null => {
  if (cents === null) return null;
  const rate = perHourCents(cents, hours);
  return rate === null ? null : centsToNumber(rate);
};

/** Share of two hour totals in basis points, through the one rounding rule (hours as hundredths). */
const hoursShareBp = (part: number, whole: number): number | null =>
  ratioBp(Math.round(part * 100), Math.round(whole * 100));

export function CostView({ sites, today }: { readonly sites: readonly SiteDTO[]; readonly today: string }) {
  const { state, setState } = useRange(today, 'last_30');
  const params = { from: state.from, to: state.to, siteId: state.siteId };
  const entriesHref = routes.logEntries({ from: state.from, to: state.to });
  const summary = useLaborSummary(params);
  const byType = useProfit('type', params);
  const byClient = useProfit('client', params);
  const data = summary.data;

  const totals = useMemo(() => {
    const classes = data?.byClass ?? [];
    const direct = classes.reduce((sum, row) => sum + Number(row.directHours), 0);
    const indirect = classes.reduce((sum, row) => sum + Number(row.indirectHours), 0);
    const overtime = classes.reduce((sum, row) => sum + Number(row.overtimeHours), 0);
    const labor = centsToNumber(sumCents(classes.map((row) => row.laborCents ?? 0)));
    const indirectCents = centsToNumber(sumCents(classes.map((row) => row.indirectCents ?? 0)));
    return { direct, indirect, overtime, labor, indirectCents, hours: direct + indirect };
  }, [data]);

  const revenue = byType.data?.total.revenueCents ?? null;

  if (summary.isLoading)
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <RangeBar state={state} onChange={setState} sites={sites} today={today} />
        <StatRow label="Labor cost numbers">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} height={96} className="w-full" rounded="lg" />
          ))}
        </StatRow>
      </div>
    );

  /** The labor class table on screen as a CSV file, in the order shown. */
  const exportCsv = () => {
    const rows = (data?.byClass ?? []).map((row) => {
      const hours = Number(row.directHours) + Number(row.indirectHours);
      return [
        row.name,
        rawCell(row.directHours),
        rawCell(formatMoneyPlain(row.laborCents)),
        rawCell(formatMoneyPlain(perHour(row.laborCents, row.directHours))),
        hours > 0 ? formatPercentBp(hoursShareBp(Number(row.overtimeHours), hours)) : '',
        rawCell(row.indirectHours),
        rawCell(formatMoneyPlain(row.indirectCents)),
      ];
    });
    downloadCsv(
      `labor-cost-${state.from}-to-${state.to}.csv`,
      [
        'Labor class',
        'Labor hours on jobs',
        'Labor cost on jobs',
        'Cost of an hour',
        'Overtime share',
        'Hours not on a job',
        'Cost of time not on a job',
      ],
      rows,
    );
    toast.success(`Saved ${rows.length} ${rows.length === 1 ? 'row' : 'rows'} as a CSV file`);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="cost-view">
      <SavedViewsBar page="labor" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RangeBar state={state} onChange={setState} sites={sites} today={today} />
        <Button
          variant="secondary"
          leadingIcon={<Download aria-hidden />}
          onClick={exportCsv}
          disabled={!data || data.byClass.length === 0}
          data-testid="labor-cost-export"
        >
          Export CSV
        </Button>
      </div>
      {summary.isError ? (
        <Panel>
          <div role="alert" className="flex flex-col items-center gap-3 py-8 text-center">
            <p className="text-base font-medium text-fg">We could not load labor cost</p>
            <p className="text-sm text-fg-muted">{summary.error.message}</p>
            <Button
              variant="secondary"
              leadingIcon={<RefreshCw aria-hidden />}
              onClick={() => void summary.refetch()}
            >
              Try again
            </Button>
          </div>
        </Panel>
      ) : !data || totals.hours === 0 ? (
        <Panel>
          <Teach
            icon={Users}
            title="No labor cost in these days"
            why="Once hours are logged and a rate is set, labor cost shows here by kind of worker, job type and client, with the share that was overtime."
            points={[
              'Labor cost by labor class, job type and client',
              'Overtime share',
              'Labor as a share of revenue',
            ]}
            actions={
              <>
                <ButtonLink href={routes.log()} variant="secondary">
                  Log work
                </ButtonLink>
                <ButtonLink href={routes.labor('rates')} variant="secondary">
                  Set labor rates
                </ButtonLink>
              </>
            }
          />
        </Panel>
      ) : (
        <>
          <StatRow label="Labor cost numbers">
            <StatTile
              label="Labor cost on jobs"
              href={entriesHref}
              explain={
                <ExplainStatic
                  title="Labor cost on jobs"
                  rule="Every hour logged on a job, times the real cost of an hour for that labor class on that day. Overtime hours cost more."
                  rows={[
                    { label: 'Labor hours on jobs', value: formatHours(totals.direct) },
                    { label: 'Labor cost on jobs', value: formatMoney(totals.labor), kind: 'total' },
                  ]}
                />
              }
              value={statValue(formatMoney(totals.labor, { cents: false }))}
            />
            <StatTile
              label="Real cost of an hour, on average"
              href={null}
              value={statValue(
                formatMoneyPerHour(perHour(totals.labor, totals.direct.toFixed(2)), {
                  empty: 'No hours',
                }),
              )}
              explain={
                <Popover>
                  <PopoverTrigger asChild>
                    <IconButton
                      label="How we got the average cost of an hour"
                      icon={<Info aria-hidden />}
                      size="sm"
                      variant="ghost"
                    />
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-80 max-w-[calc(100vw-32px)] text-sm text-fg-secondary"
                  >
                    <h3 className="mb-1 text-sm font-semibold text-fg">How we got this</h3>
                    <p className="tabular-nums">
                      {formatMoney(totals.labor)} of labor cost divided by {formatHours(totals.direct)} labor
                      hours on jobs.
                    </p>
                    <p className="mt-1">
                      Each entry was costed at the real cost of an hour for its labor class on that day: wage,
                      plus taxes and benefits, plus overhead. Overtime hours cost more.
                    </p>
                  </PopoverContent>
                </Popover>
              }
            />
            {revenue !== null && revenue > 0 ? (
              <StatTile
                label="Labor as a share of revenue"
                href={routes.profit({ by: 'job', from: state.from, to: state.to })}
                explain={
                  <ExplainStatic
                    title="Labor as a share of revenue"
                    rule="Labor cost on jobs divided by the revenue the work earned in the same days."
                    rows={[
                      { label: 'Labor cost on jobs', value: formatMoney(totals.labor) },
                      { label: 'Revenue earned', value: revenue === null ? 'Hidden' : formatMoney(revenue) },
                      {
                        label: 'Labor share',
                        value:
                          revenue !== null && revenue > 0
                            ? formatPercentBp(ratioBp(totals.labor, revenue))
                            : 'No revenue yet',
                        kind: 'total',
                      },
                    ]}
                  />
                }
                value={statValue(
                  revenue !== null && revenue > 0 ? formatPercentBp(ratioBp(totals.labor, revenue)) : null,
                  'No revenue yet',
                )}
              />
            ) : null}
            {totals.overtime > 0 ? (
              <StatTile
                label="Overtime share"
                href={entriesHref}
                explain={
                  <ExplainStatic
                    title="Overtime share"
                    rule="Overtime hours divided by all labor hours, on jobs and not on a job."
                    rows={[
                      { label: 'Overtime hours', value: formatHours(totals.overtime) },
                      { label: 'All labor hours', value: formatHours(totals.hours) },
                      {
                        label: 'Overtime share',
                        value:
                          totals.hours > 0
                            ? formatPercentBp(hoursShareBp(totals.overtime, totals.hours))
                            : 'No hours yet',
                        kind: 'total',
                      },
                    ]}
                  />
                }
                value={statValue(
                  totals.hours > 0 ? formatPercentBp(hoursShareBp(totals.overtime, totals.hours)) : null,
                  'No hours yet',
                )}
                caption={
                  <span>
                    {formatHours(totals.overtime, { maxDigits: 0 })} overtime hours of{' '}
                    {formatHours(totals.hours, { maxDigits: 0 })}
                  </span>
                }
              />
            ) : null}
          </StatRow>

          {/* One labor class repeats the numbers above, unless some of its hours are off the jobs or have no rate. */}
          {data.byClass.length > 1 || totals.indirect > 0 || data.byClass.some((row) => row.needsRate > 0) ? (
            <Panel title="Labor cost by labor class">
              {data.byClass.length > 1 ? (
                <BarChart
                  title="Labor cost by labor class"
                  description="Money spent on hours on jobs and on time not on a job, for each labor class."
                  labels={data.byClass.map((row) => row.name)}
                  orientation="horizontal"
                  mode="stacked"
                  format="money"
                  height={Math.max(160, data.byClass.length * 44)}
                  tableToggle
                  series={[
                    { id: 'jobs', label: 'On jobs', values: data.byClass.map((row) => row.laborCents) },
                    {
                      id: 'indirect',
                      label: 'Not on a job',
                      values: data.byClass.map((row) => row.indirectCents),
                    },
                  ]}
                />
              ) : null}
              {/* Phones: one card per labor class, with the cost as label and value. */}
              <ul
                className="mt-4 flex flex-col divide-y divide-border-subtle border-t border-border-subtle sm:hidden"
                aria-label="Labor cost by labor class"
                data-testid="labor-class-cards"
              >
                {data.byClass.map((row) => {
                  const hours = Number(row.directHours) + Number(row.indirectHours);
                  const overtime =
                    hours > 0 && Number(row.overtimeHours) > 0
                      ? formatPercentBp(hoursShareBp(Number(row.overtimeHours), hours))
                      : null;
                  return (
                    <li key={row.laborClassId ?? 'none'} className="flex flex-col gap-2 py-3">
                      <p className="text-sm font-medium text-fg">
                        {row.name}
                        {row.needsRate > 0 ? (
                          <span className="ml-2 text-xs font-normal text-warning-text">
                            {row.needsRate} with no rate
                          </span>
                        ) : null}
                      </p>
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm tabular-nums">
                        <StatPair label="Labor cost" value={formatMoney(row.laborCents)} strong />
                        <StatPair
                          label="Cost of an hour"
                          value={formatMoney(perHour(row.laborCents, row.directHours), { empty: 'None' })}
                          strong
                        />
                        <StatPair label="Labor hours" value={formatHours(row.directHours)} />
                        <StatPair
                          label="Not on a job"
                          value={row.indirectCents ? formatMoney(row.indirectCents) : 'None'}
                        />
                        {overtime ? <StatPair label="Overtime share" value={overtime} /> : null}
                      </dl>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 hidden overflow-x-auto sm:block">
                <Table className="min-w-[620px]">
                  <TableHead>
                    <TableRow className="hover:bg-transparent">
                      <TableHeaderCell>Labor class</TableHeaderCell>
                      <TableHeaderCell numeric>Labor hours</TableHeaderCell>
                      <TableHeaderCell numeric>Labor cost</TableHeaderCell>
                      <TableHeaderCell numeric>Cost of an hour</TableHeaderCell>
                      <TableHeaderCell numeric>Overtime share</TableHeaderCell>
                      <TableHeaderCell numeric>Not on a job</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.byClass.map((row) => {
                      const hours = Number(row.directHours) + Number(row.indirectHours);
                      return (
                        <TableRow key={row.laborClassId ?? 'none'}>
                          <TableCell>
                            {row.name}
                            {row.needsRate > 0 ? (
                              <span className="ml-2 text-xs text-warning-text">
                                {row.needsRate} with no rate
                              </span>
                            ) : null}
                          </TableCell>
                          <TableCell numeric>{formatHours(row.directHours)}</TableCell>
                          <TableCell numeric>{formatMoney(row.laborCents)}</TableCell>
                          <TableCell numeric>
                            {formatMoney(perHour(row.laborCents, row.directHours), { empty: '' })}
                          </TableCell>
                          <TableCell numeric>
                            {hours > 0 && Number(row.overtimeHours) > 0
                              ? formatPercentBp(hoursShareBp(Number(row.overtimeHours), hours))
                              : ''}
                          </TableCell>
                          <TableCell numeric>
                            {row.indirectCents ? formatMoney(row.indirectCents) : ''}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </Panel>
          ) : null}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <GroupTable
              title="Labor cost by job type"
              first="Job type"
              rows={byType.data?.rows}
              loading={byType.isLoading}
              error={byType.isError ? byType.error.message : null}
            />
            <GroupTable
              title="Labor cost by client"
              first="Client"
              rows={byClient.data?.rows}
              loading={byClient.isLoading}
              error={byClient.isError ? byClient.error.message : null}
            />
          </div>
        </>
      )}
    </div>
  );
}

function GroupTable({
  title,
  first,
  rows,
  loading,
  error,
}: {
  readonly title: string;
  readonly first: string;
  readonly rows: readonly ProfitRowDTO[] | undefined;
  readonly loading: boolean;
  readonly error: string | null;
}) {
  const sorted = useMemo(
    () =>
      [...(rows ?? [])]
        .filter((row) => (row.laborCents ?? 0) !== 0 || Number(row.hours) > 0)
        .sort((a, b) => (b.laborCents ?? 0) - (a.laborCents ?? 0)),
    [rows],
  );
  // One row would repeat the numbers above (docs/design/UI-NOISE.md rule 4).
  if (!loading && !error && sorted.length < 2) return null;
  return (
    <Panel title={title} bodyClassName="p-0">
      {loading ? (
        <div className="p-4">
          <Skeleton height={120} className="w-full" />
        </div>
      ) : error ? (
        <p role="alert" className="px-4 py-4 text-sm text-danger-text">
          We could not load this table. {error}
        </p>
      ) : (
        <>
          <ul
            className="flex flex-col divide-y divide-border-subtle sm:hidden"
            aria-label={title}
            data-testid="labor-group-cards"
          >
            {sorted.map((row) => (
              <li key={row.key} className="flex flex-col gap-2 px-4 py-3">
                <p className="truncate text-sm font-medium text-fg">{row.label}</p>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm tabular-nums">
                  <StatPair label="Labor cost" value={formatMoney(row.laborCents)} strong />
                  <StatPair
                    label="Cost of an hour"
                    value={formatMoney(perHour(row.laborCents, row.hours), { empty: 'None' })}
                    strong
                  />
                  <StatPair label="Labor hours" value={formatHours(row.hours)} />
                  {row.laborPctBp === null ? null : (
                    <StatPair label="Share of revenue" value={formatPercentBp(row.laborPctBp)} />
                  )}
                </dl>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <Table className="min-w-[520px]">
              <TableHead>
                <TableRow className="hover:bg-transparent">
                  <TableHeaderCell>{first}</TableHeaderCell>
                  <TableHeaderCell numeric>Labor hours</TableHeaderCell>
                  <TableHeaderCell numeric>Labor cost</TableHeaderCell>
                  <TableHeaderCell numeric>Cost of an hour</TableHeaderCell>
                  <TableHeaderCell numeric>Share of revenue</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {sorted.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="max-w-[240px] truncate" title={row.label}>
                      {row.label}
                    </TableCell>
                    <TableCell numeric>{formatHours(row.hours)}</TableCell>
                    <TableCell numeric>{formatMoney(row.laborCents)}</TableCell>
                    <TableCell numeric>
                      {formatMoney(perHour(row.laborCents, row.hours), { empty: '' })}
                    </TableCell>
                    <TableCell numeric>
                      {row.laborPctBp === null ? '' : formatPercentBp(row.laborPctBp)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </Panel>
  );
}

/** One label and value of a phone card. */
function StatPair({
  label,
  value,
  strong,
}: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className={cn('text-fg', strong && 'font-medium')}>{value}</dd>
    </div>
  );
}
