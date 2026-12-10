'use client';
/**
 * `/attendance` (docs/crew/SPEC.md 4.7 and 6.1): late, early out, no call no show and called out, by
 * site and date range, with a per person count. Excuse or void with a reason, mark someone called out,
 * export the view as CSV. The day rollover finds events on its own at about 3:00 AM site time, so
 * nobody types a late; a fix to a punch or approved time off changes the record right away.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CalendarClock, Download, ListChecks, PhoneOff } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Teach } from '@/components/crew/teach';
import {
  Button,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  ToggleGroup,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { AttendanceDto, AttendanceEventDto } from '@/server/domain/attendance';
import { addDays, formatDate } from '@/lib/dates';
import { routes } from '@/lib/routes';
import { ATTENDANCE_KINDS, ATTENDANCE_LABELS, type AttendanceKind } from '@/lib/time/attendance';
import { CalledOutDialog, EventDialog, EventRow, KIND_ICON } from './event-bits';

const RANGES = [
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
] as const;

function query(
  data: AttendanceDto,
  next: Partial<Record<'site' | 'from' | 'to' | 'kind' | 'state' | 'person', string | null>>,
): string {
  const params = new URLSearchParams();
  const pick = <K extends keyof typeof next>(key: K, fallback: string | null) =>
    key in next ? next[key] : fallback;
  const entries: [string, string | null | undefined][] = [
    ['site', pick('site', data.siteId)],
    ['from', pick('from', data.from)],
    ['to', pick('to', data.to)],
    ['kind', pick('kind', data.kind)],
    ['state', pick('state', data.state === 'open' ? null : data.state)],
    ['person', pick('person', data.personId)],
  ];
  for (const [key, value] of entries) if (value) params.set(key, value);
  return params.toString();
}

function Total({
  kind,
  value,
  active,
  onClick,
}: {
  readonly kind: AttendanceKind;
  readonly value: number;
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  const Icon = KIND_ICON[kind];
  const tone =
    kind === 'no_call_no_show'
      ? 'bg-danger-subtle text-danger-text'
      : kind === 'called_out'
        ? 'bg-info-subtle text-info-text'
        : 'bg-warning-subtle text-warning-text';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-3 rounded-xl border bg-panel px-4 py-3 text-left shadow-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus',
        active ? 'border-primary ring-1 ring-primary' : 'border-border-subtle',
      )}
      data-testid={`total-${kind}`}
    >
      <span
        className={cn(
          'flex size-10 items-center justify-center rounded-lg',
          value > 0 ? tone : 'bg-sunken text-icon',
        )}
      >
        <Icon aria-hidden className="size-5" />
      </span>
      <span>
        <span className="block text-2xl font-semibold leading-none text-fg tabular-nums">{value}</span>
        <span className="mt-1 block text-xs text-fg-secondary">{ATTENDANCE_LABELS[kind]}</span>
      </span>
    </button>
  );
}

export function AttendanceView({
  data,
  canExport,
}: {
  readonly data: AttendanceDto;
  readonly canExport: boolean;
}) {
  const router = useRouter();
  const [acting, setActing] = useState<{
    event: AttendanceEventDto;
    act: 'excuse' | 'unexcuse' | 'void';
  } | null>(null);
  const [calling, setCalling] = useState(false);
  const go = (next: Parameters<typeof query>[1]) => router.push(`/attendance?${query(data, next)}`);
  const days = Math.round((Date.parse(data.to) - Date.parse(data.from)) / 86_400_000) + 1;
  const rangeValue = RANGES.find((range) => Number(range.value) === days)?.value ?? 'custom';
  const lastRollover =
    data.sites
      .map((site) => site.lastRollover)
      .filter((date): date is string => Boolean(date))
      .sort()[0] ?? null;
  const personName = data.personId
    ? (data.counts.find((count) => count.personId === data.personId)?.name ??
      data.events[0]?.name ??
      'one person')
    : null;
  const anyEver = data.events.length > 0 || Object.values(data.totals).some((value) => value > 0);

  return (
    <div className="flex flex-col gap-4" data-testid="attendance">
      <div className="flex flex-wrap items-center gap-2">
        {data.sites.length > 1 ? (
          <div className="w-full sm:w-52">
            <Select
              aria-label="Site"
              value={data.siteId ?? 'all'}
              onValueChange={(value) => go({ site: value === 'all' ? null : value })}
              options={[
                { value: 'all', label: 'Every site' },
                ...data.sites.map((site) => ({ value: site.id, label: site.name })),
              ]}
            />
          </div>
        ) : null}
        <ToggleGroup
          label="Range"
          value={rangeValue}
          onValueChange={(value) =>
            value === 'custom' ? undefined : go({ from: addDays(data.to, -(Number(value) - 1)), to: data.to })
          }
          options={[
            ...RANGES,
            ...(rangeValue === 'custom'
              ? [{ value: 'custom' as const, label: `${formatDate(data.from)} to ${formatDate(data.to)}` }]
              : []),
          ]}
        />
        <ToggleGroup
          label="Show"
          value={data.state}
          onValueChange={(value) => go({ state: value === 'open' ? null : value })}
          options={[
            { value: 'open', label: 'Counting' },
            { value: 'excused', label: 'Excused' },
            { value: 'voided', label: 'Voided' },
            { value: 'all', label: 'All' },
          ]}
        />
        <div className="ml-auto flex flex-wrap gap-2">
          {canExport ? (
            <a
              href={`/api/v1/export/attendance.csv?${query(data, {})}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-input bg-panel px-3 text-sm font-medium text-fg hover:bg-muted focus-visible:outline-2 focus-visible:outline-focus"
              data-testid="attendance-csv"
            >
              <Download aria-hidden className="size-4" />
              CSV
            </a>
          ) : null}
          {data.canEdit ? (
            <Button
              leadingIcon={<PhoneOff aria-hidden />}
              onClick={() => setCalling(true)}
              data-testid="mark-called-out"
            >
              Mark called out
            </Button>
          ) : null}
        </div>
      </div>

      {personName ? (
        <p className="text-sm text-fg-secondary">
          Showing {personName} only.{' '}
          <button
            type="button"
            className="font-medium text-fg-link hover:underline"
            onClick={() => go({ person: null })}
          >
            Show everyone
          </button>
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {ATTENDANCE_KINDS.map((kind) => (
          <Total
            key={kind}
            kind={kind}
            value={data.totals[kind]}
            active={data.kind === kind}
            onClick={() => go({ kind: data.kind === kind ? null : kind })}
          />
        ))}
      </div>

      {!anyEver ? (
        <Panel>
          <Teach
            icon={ListChecks}
            title="Nobody was late or missed a shift in these days"
            why="Every night at about 3:00 AM site time Crew checks each published shift against the time clock. Late arrivals, early outs and no call, no shows land here on their own, so nobody has to type them."
            points={[
              'Grace minutes come from Labor rules',
              'Approved time off means no event',
              'Excuse with a reason, or void a wrong one',
              'Called out stops a no call, no show',
            ]}
            footnote={
              lastRollover ? `Checked through ${formatDate(lastRollover)}.` : 'The first check runs tonight.'
            }
          />
        </Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-xl border border-border-subtle bg-panel shadow-xs">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
              <h2 className="text-base font-semibold text-fg">
                {data.kind ? ATTENDANCE_LABELS[data.kind] : 'Every event'}
              </h2>
              <span className="flex items-center gap-1.5 text-xs text-fg-secondary">
                <CalendarClock aria-hidden className="size-3.5" />
                {formatDate(data.from)} to {formatDate(data.to)}
                {lastRollover ? ` · checked through ${formatDate(lastRollover)}` : ''}
              </span>
            </header>
            {data.events.length === 0 ? (
              <p className="px-4 py-6 text-sm text-fg-muted">Nothing here with these filters.</p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {data.events.map((event) => (
                  <EventRow
                    key={event.id}
                    event={event}
                    canEdit={data.canEdit}
                    onAct={(item, act) => setActing({ event: item, act })}
                  />
                ))}
              </ul>
            )}
            {data.truncated ? (
              <p className="border-t border-border-subtle px-4 py-2 text-xs text-fg-secondary">
                Showing the newest 500. Pick a shorter range or a site to see the rest.
              </p>
            ) : null}
          </section>

          <Panel title="Per person" bodyClassName="p-0">
            {data.counts.length === 0 ? (
              <p className="px-4 py-4 text-sm text-fg-muted">
                Nobody has an event that counts in this range.
              </p>
            ) : (
              <Table data-testid="attendance-counts">
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Person</TableHeaderCell>
                    <TableHeaderCell numeric title="Late">
                      Late
                    </TableHeaderCell>
                    <TableHeaderCell numeric title="Left early">
                      Early
                    </TableHeaderCell>
                    <TableHeaderCell numeric title="No call, no show">
                      No show
                    </TableHeaderCell>
                    <TableHeaderCell numeric title="Called out">
                      Called
                    </TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.counts.slice(0, 50).map((count) => (
                    <TableRow key={count.personId}>
                      <TableCell className="max-w-[11rem]">
                        <Link
                          href={`/attendance?${query(data, { person: count.personId })}`}
                          className="block truncate whitespace-nowrap text-fg hover:underline"
                          title={count.name}
                        >
                          {count.name}
                        </Link>
                      </TableCell>
                      <TableCell numeric>{count.late || ''}</TableCell>
                      <TableCell numeric>{count.earlyOut || ''}</TableCell>
                      <TableCell numeric className={count.noShow > 0 ? 'font-semibold text-danger-text' : ''}>
                        {count.noShow || ''}
                      </TableCell>
                      <TableCell numeric>{count.calledOut || ''}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="border-t border-border-subtle px-4 py-2 text-xs text-fg-secondary">
              Excused and voided events do not count. Crew keeps the full record of each event so you can
              review it with the person.{' '}
              <Link
                href={routes.settingsRules()}
                className="text-fg-link underline underline-offset-2 hover:decoration-2"
              >
                Grace minutes
              </Link>
            </p>
          </Panel>
        </div>
      )}
      {acting ? <EventDialog event={acting.event} act={acting.act} onClose={() => setActing(null)} /> : null}
      {calling ? (
        <CalledOutDialog people={data.people} today={data.today} onClose={() => setCalling(false)} />
      ) : null}
    </div>
  );
}
