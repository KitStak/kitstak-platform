'use client';
/**
 * Payroll export (docs/crew/SPEC.md 6.1 `/time/export`, 7.1): pick approved weeks and sites, the layout,
 * preview the rows, then download. Every download is logged; the page warns when a week was already
 * exported or changed after it was exported, and lists past files to download again.
 */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Lock,
} from 'lucide-react';
import { Teach } from '@/components/crew/teach';
import { ButtonLink } from '@/components/crew/button-link';
import { Panel } from '@/components/layout/page';
import { Badge, Button, Checkbox, toast } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { createExportAction, previewExportAction } from '@/server/actions/time';
import type { PayrollCodesDto } from '@/server/domain/payroll-codes';
import type { ExportCenterDto, ExportPreview, ExportableWeek } from '@/server/domain/payroll-export';
import { useRun } from '@/features/people/bits';
import { addDays, formatDate, formatWhen } from '@/lib/dates';
import {
  PAYROLL_LAYOUT_DESCRIPTIONS,
  PAYROLL_LAYOUT_LABELS,
  PAYROLL_LAYOUTS,
  type PayrollLayout,
} from '@/lib/time/hours';
import { isProviderLayout } from '@/lib/time/provider-files';
import { routes } from '@/lib/routes';
import { EarningCodes } from './earning-codes';

const key = (week: Pick<ExportableWeek, 'siteId' | 'weekStart'>) => `${week.siteId}|${week.weekStart}`;
/** A moment as a calendar day on the reader's clock. */
const dayOf = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(iso));

function WeekLine({
  week,
  checked,
  onToggle,
}: {
  readonly week: ExportableWeek;
  readonly checked: boolean;
  readonly onToggle: (on: boolean) => void;
}) {
  const waiting = week.status === 'waiting';
  return (
    <li
      className={cn('flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center', waiting && 'bg-sunken/60')}
      data-testid="export-week"
    >
      <div className="min-w-0 flex-1">
        {waiting ? (
          <p className="text-sm">
            <span className="font-medium text-fg">{week.siteName}</span>{' '}
            <span className="text-fg-secondary">
              · {week.people} people · {week.hours} hours
            </span>
          </p>
        ) : (
          <Checkbox
            label={
              <span>
                <span className="font-medium text-fg">{week.siteName}</span>{' '}
                <span className="text-fg-secondary tabular-nums">
                  · {week.people} people · {week.hours} hours
                </span>
              </span>
            }
            description={`Approved by ${week.approvedBy ?? 'a supervisor'} on ${formatWhen(week.approvedAt)}`}
            checked={checked}
            onCheckedChange={(on) => onToggle(on === true)}
            data-testid="export-week-check"
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
        {waiting ? (
          <>
            <Badge tone="neutral" icon={<Clock3 aria-hidden className="size-3.5" />}>
              Waiting for approval
            </Badge>
            <Link
              href={routes.time(week.siteId, week.weekStart)}
              className="text-xs font-medium text-fg-link hover:underline"
            >
              Open
            </Link>
          </>
        ) : week.changedSinceExport ? (
          <Badge tone="warning" icon={<AlertTriangle aria-hidden className="size-3.5" />}>
            Changed after export
          </Badge>
        ) : week.lastExportedAt ? (
          <Badge tone="info" icon={<History aria-hidden className="size-3.5" />}>
            Exported {dayOf(week.lastExportedAt)}
          </Badge>
        ) : (
          <Badge tone="success" icon={<Lock aria-hidden className="size-3.5" />}>
            Ready to send
          </Badge>
        )}
      </div>
    </li>
  );
}

export function ExportView({
  center,
  codes: startCodes,
}: {
  readonly center: ExportCenterDto;
  readonly codes: PayrollCodesDto;
}) {
  const [codes, setCodes] = useState(startCodes);
  const { run, pending } = useRun();
  const fresh = useMemo(
    () =>
      new Set(
        center.weeks
          .filter((week) => week.status === 'approved' && (!week.lastExportedAt || week.changedSinceExport))
          .map(key),
      ),
    [center.weeks],
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(fresh);
  const [layout, setLayout] = useState<PayrollLayout>('generic_week');
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const byWeek = useMemo(() => {
    const map = new Map<string, ExportableWeek[]>();
    for (const week of center.weeks) map.set(week.weekStart, [...(map.get(week.weekStart) ?? []), week]);
    return [...map.entries()];
  }, [center.weeks]);
  const picks = center.weeks
    .filter((week) => week.status === 'approved' && picked.has(key(week)))
    .map((week) => ({ siteId: week.siteId, weekStart: week.weekStart }));
  const toggle = (week: ExportableWeek, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(key(week));
    else next.delete(key(week));
    setPicked(next);
    setPreview(null);
  };

  const doPreview = async () => {
    const result = await run('preview', () => previewExportAction({ weeks: picks, layout }), {
      refresh: false,
      failure: 'No preview',
    });
    if (result) setPreview(result);
  };
  const doDownload = async () => {
    const made = await run('download', () => createExportAction({ weeks: picks, layout }), {
      failure: 'The file was not made',
    });
    if (made) {
      toast.success('File ready', `${made.rowCount} rows, ${made.total} hours. Crew logged this export.`);
      window.location.assign(made.url);
    }
  };

  if (center.weeks.length === 0) {
    return (
      <Teach
        icon={FileSpreadsheet}
        title="No approved weeks yet"
        why="Payroll files come from approved weeks only, so payroll pays exactly what a supervisor checked. Approve a week on Time, then send it from here."
        points={[
          'Pick approved weeks and sites',
          'By week, by day, or a file for ADP, Paychex, Gusto or QuickBooks',
          'Preview the rows before you download',
          'A warning when a week changed after its export',
        ]}
        actions={<ButtonLink href={routes.time()}>Open timesheets</ButtonLink>}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="payroll-export">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel title="1. Pick the weeks" bodyClassName="p-0">
          <div className="flex flex-col divide-y divide-border-subtle">
            {byWeek.map(([weekStart, weeks]) => (
              <section key={weekStart}>
                <h3 className="bg-sunken px-4 py-2 text-xs font-semibold text-fg-secondary">
                  Week of {formatDate(weekStart)} to {formatDate(addDays(weekStart, 6))}
                </h3>
                <ul className="divide-y divide-border-subtle">
                  {weeks.map((week) => (
                    <WeekLine
                      key={key(week)}
                      week={week}
                      checked={picked.has(key(week))}
                      onToggle={(on) => toggle(week, on)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Panel>
        <div className="flex flex-col gap-4">
          <Panel title="2. Pick the layout">
            <fieldset className="flex flex-col gap-2">
              <legend className="sr-only">Layout</legend>
              {PAYROLL_LAYOUTS.map((value) => (
                <div key={value} className="contents">
                  {value === 'adp_wfn' ? (
                    <p className="mt-2 text-xs font-semibold text-fg-secondary">
                      Ready for your payroll service
                    </p>
                  ) : null}
                  <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border-subtle p-3 hover:bg-muted has-[:checked]:border-primary has-[:checked]:bg-primary-subtle">
                    <input
                      type="radio"
                      name="layout"
                      className="mt-1 accent-[var(--color-primary)]"
                      checked={layout === value}
                      onChange={() => {
                        setLayout(value);
                        setPreview(null);
                      }}
                      data-testid={`export-layout-${value}`}
                    />
                    <span>
                      <span className="block text-sm font-semibold text-fg">
                        {PAYROLL_LAYOUT_LABELS[value]}
                      </span>
                      <span className="block text-xs text-fg-secondary">
                        {PAYROLL_LAYOUT_DESCRIPTIONS[value]}
                      </span>
                    </span>
                  </label>
                </div>
              ))}
            </fieldset>
            {isProviderLayout(layout) ? (
              <EarningCodes
                key={layout}
                layout={layout}
                codes={codes}
                onSaved={(next) => {
                  setCodes(next);
                  setPreview(null);
                }}
              />
            ) : null}
            <p className="mt-3 text-xs text-fg-secondary">
              Hours only. Payroll keeps the pay rates, so no wage is ever in the file. Pick the layout your
              payroll tool reads, then upload the file there. Run one test import the first time you use a
              payroll service file.
            </p>
          </Panel>
          <Panel title="3. Check and download">
            <p className="text-sm text-fg-secondary">
              {picks.length === 0
                ? 'Pick at least one approved week.'
                : `${picks.length} ${picks.length === 1 ? 'week' : 'weeks'} picked.`}
            </p>
            <div className="mt-3 flex flex-col gap-2">
              <Button
                variant="secondary"
                leadingIcon={<Eye aria-hidden />}
                disabled={picks.length === 0}
                loading={pending === 'preview'}
                onClick={() => void doPreview()}
                data-testid="export-preview"
              >
                Preview the rows
              </Button>
              <Button
                leadingIcon={<Download aria-hidden />}
                disabled={picks.length === 0}
                loading={pending === 'download'}
                onClick={() => void doDownload()}
                data-testid="export-download"
              >
                Download the file
              </Button>
            </div>
          </Panel>
        </div>
      </div>

      {preview ? (
        <Panel
          title={`Preview: ${preview.rowCount} rows, ${preview.people} people`}
          action={
            <span className="text-sm font-semibold text-fg tabular-nums" data-testid="export-preview-total">
              {preview.totals.total} hours
            </span>
          }
        >
          {preview.warnings.length > 0 ? (
            <ul className="mb-3 flex flex-col gap-1.5" data-testid="export-warnings">
              {preview.warnings.map((line) => (
                <li
                  key={line}
                  className="flex items-start gap-2 rounded-lg bg-warning-subtle px-3 py-2 text-sm text-warning-text"
                >
                  <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-3 flex items-center gap-2 text-sm text-fg-secondary">
              <CheckCircle2 aria-hidden className="size-4 text-success-text" />
              None of these weeks went to payroll before.
            </p>
          )}
          <dl className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Regular', preview.totals.regular],
              ['Overtime', preview.totals.overtime],
              ['Double time', preview.totals.doubleTime],
              ['Total', preview.totals.total],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-sunken px-3 py-2">
                <dt className="text-xs text-fg-secondary">{label}</dt>
                <dd className="text-base font-semibold text-fg tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-border-subtle">
            <table className="w-full text-xs" data-testid="export-preview-table">
              <thead className="sticky top-0 bg-sunken text-fg-secondary">
                <tr>
                  {preview.columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className="whitespace-nowrap px-2 py-1.5 text-left font-mono font-medium"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {preview.rows.map((cells, index) => (
                  <tr key={index}>
                    {cells.map((cell, cellIndex) => (
                      <td key={cellIndex} className="whitespace-nowrap px-2 py-1 tabular-nums">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.shown < preview.rowCount ? (
            <p className="mt-2 text-xs text-fg-secondary">
              Showing the first {preview.shown} rows. The file has all {preview.rowCount}.
            </p>
          ) : null}
        </Panel>
      ) : null}

      <Panel title="Past exports" bodyClassName="p-0">
        {center.past.length === 0 ? (
          <p className="px-4 py-4 text-sm text-fg-secondary">
            No exports yet. Each file you download is listed here with who made it and when, so you can send
            it again.
          </p>
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="export-past">
            {center.past.map((item) => (
              <li key={item.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-fg">
                    {formatWhen(item.createdAt)} by {item.createdBy}
                  </p>
                  <p className="text-xs text-fg-secondary tabular-nums">
                    {item.layout} · {item.rowCount} rows · {item.total} hours ·{' '}
                    {item.weeks.map((week) => `${week.siteName} ${formatDate(week.weekStart)}`).join(', ')}
                  </p>
                  {item.weeks.some((week) => week.changedSince) ? (
                    <p className="mt-1 flex items-center gap-1 text-xs font-medium text-warning-text">
                      <AlertTriangle aria-hidden className="size-3.5" />A week in this file was reopened or
                      changed after it was sent.
                    </p>
                  ) : null}
                </div>
                <a
                  href={`/api/v1/payroll/${item.id}.csv`}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-fg-link hover:underline"
                  data-testid="export-past-download"
                >
                  <Download aria-hidden className="size-4" />
                  Download again
                </a>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
