'use client';
import { useProduction } from '@/lib/hooks/use-programs';
import { useRef, useState, type ReactNode } from 'react';
import { Presentation, Printer, X } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui/table';
import { Button, cn, ProgressBar } from '@/components/ui';
import type { getProduction } from '@/server/domain/programs/production';

type Dashboard = Awaited<ReturnType<typeof getProduction>>;
const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const date = (value: string) =>
  new Date(value + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const note = 'text-xs text-fg-muted';

function Schedule({ data: d }: { data: Dashboard }) {
  const [selected, select] = useState<string | null>(null);
  const active = d.schedule.find((day) => day.day === selected);
  return (
    <Panel title="Next 14 days" action={<span className={note}>Open {d.unit}</span>} bodyClassName="p-0">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-b-xl bg-border-subtle sm:grid-cols-7 print:grid-cols-7">
        {d.schedule.map(({ day, remaining, orders, working }) => {
          const label = new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC',
          });
          const blocked = orders.some((o) => o.held);
          return (
            <button
              key={day}
              type="button"
              disabled={!orders.length}
              aria-expanded={selected === day}
              onClick={() => select(day === selected ? null : day)}
              className={cn(
                'flex min-w-0 flex-col px-2 py-2 text-left text-xs enabled:hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                selected === day ? 'bg-selected' : 'bg-panel',

                !orders.length && 'text-fg-muted',
              )}
            >
              <time
                dateTime={day}
                aria-current={day === d.today ? 'date' : undefined}
                className={day === d.today ? 'font-semibold text-fg' : 'font-medium text-fg-secondary'}
              >
                {label}
              </time>
              <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
                {orders.length ? (
                  <>
                    <strong className="text-lg text-fg">{number(remaining)}</strong>
                    <span className={blocked ? 'text-warning-text' : 'text-fg-muted'}>
                      {orders.length} {orders.length === 1 ? 'WO' : 'WOs'}
                      {blocked ? ' · Hold' : ''}
                    </span>
                  </>
                ) : (
                  <span className="leading-7">{working ? '0' : 'Off'}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {active && (
        <div className="border-t border-border-subtle p-4 print:hidden">
          <h3 className="font-semibold">{date(active.day)}</h3>
          {active.orders.map((order) => (
            <div
              key={order.key}
              className="flex justify-between gap-2 border-b border-border-subtle py-2 text-sm"
            >
              <span>
                {order.key}
                {order.held ? ' · On hold' : ''}
              </span>
              <strong>
                {number(order.remaining)} {d.unit}
              </strong>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function Metrics({ data: d, actions }: { data: Dashboard; actions: ReactNode }) {
  const percent = d.planned ? (100 * d.fulfilled) / d.planned : null;
  const complete = d.builds > 0 && d.finished === d.builds && !d.short;
  const risk =
    d.held ||
    d.holds > 0 ||
    d.short ||
    d.shortages.length > 0 ||
    Boolean(
      d.deadline && ((d.projected && d.projected > d.deadline) || (!complete && d.deadline <= d.today)),
    );
  const peak = Math.max(0, ...d.days.map((day) => day.units));
  const load = d.capacity > 0 && d.hours !== null ? (100 * d.hours) / d.capacity : null;
  return (
    <div className="grid gap-4 tabular-nums lg:grid-cols-[1.65fr_1fr] print:grid-cols-[1.65fr_1fr]">
      <div className="flex min-w-0 flex-col gap-4">
        <Panel title="Progress" action={actions}>
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <strong className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
                {percent === null ? 'No plan' : percent.toFixed(1) + '%'}
              </strong>
              <p className="text-base">
                <strong>{number(d.fulfilled)}</strong> of {number(d.planned)} {d.unit}
              </p>
            </div>
            <ProgressBar
              className="[&>div]:h-3"
              value={percent ?? 0}
              label="Cumulative production progress"
            />
            <div className="flex flex-wrap justify-between gap-2 text-xs">
              <span>
                <strong>{number(d.remaining)}</strong> {d.unit} remaining
              </span>
              <span className={note}>
                {number(d.finished)} of {number(d.builds)} builds complete
              </span>
            </div>
            {d.built > d.fulfilled && <p className={note}>{number(d.built)} produced</p>}
          </div>
        </Panel>
        <Panel title="Throughput" action={<span className={note}>{d.unit}</span>}>
          <div className="flex gap-10">
            {(
              [
                ['Today', d.days.at(-1)?.units ?? 0],
                ['Last 7 days', d.week],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <p className={note}>{label}</p>
                <strong className="text-xl font-semibold">{number(value)}</strong>
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-7 gap-1 sm:gap-3">
            {d.days.map(({ day, units }) => (
              <div key={day} className="min-w-0 text-center text-xs">
                <div className="break-all font-semibold">{number(units)}</div>
                <div className="my-1 flex h-24 items-end border-b border-border-subtle">
                  <div
                    className="mx-auto w-2/3 rounded-t-[2px]"
                    style={{
                      backgroundColor: day === d.today ? 'var(--logo-ink)' : 'var(--chart-1)',
                      height: (peak ? (100 * units) / peak : 0) + '%',
                    }}
                  />
                </div>
                <time dateTime={day} className="text-fg-muted">
                  {day.slice(5).replace('-', '/')}
                </time>
              </div>
            ))}
          </div>
        </Panel>
        <Schedule data={d} />
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {' '}
        <Panel title="Completion">
          <dl className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <dt className={note}>Projected</dt>
              <dd className="text-xl font-semibold">
                {complete ? 'Complete' : d.held ? 'On hold' : d.projected ? date(d.projected) : 'No estimate'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className={note}>Target</dt>
              <dd>{d.deadline ? date(d.deadline) : 'Not set'}</dd>
            </div>
          </dl>
          {!complete && d.builds > 0 && (risk || (d.projected && d.deadline)) && (
            <p className={cn('mt-3 text-right text-sm', risk ? 'text-warning-text' : 'text-success-text')}>
              {risk ? 'At risk' : 'On time'}
            </p>
          )}
        </Panel>
        <Panel
          title="Planned capacity"
          action={
            <strong className="text-xl font-semibold">
              {load === null ? 'Unavailable' : number(Math.round(load * 10) / 10) + '%'}
            </strong>
          }
        >
          {load !== null && d.hours !== null ? (
            <div className="space-y-2">
              <ProgressBar value={load} label="Planned capacity today" />
              <p className={note}>
                {number(d.hours)} of {number(d.capacity)} hours today
              </p>
            </div>
          ) : (
            <p className={note}>{d.hours === null ? 'Missing standard times' : 'Daily capacity not set'}</p>
          )}
        </Panel>
        <Panel title="Materials & holds">
          <div className="space-y-2">
            {d.held && <p className={note}>Program on hold</p>}
            {d.holds > 0 && (
              <p className={note}>
                {d.holds} {d.holds === 1 ? 'work order' : 'work orders'} on hold
              </p>
            )}
            {d.short && <p className={note}>Builds closed short</p>}
            {d.shortages.length ? (
              <div className="production-shortages">
                <details>
                  <summary className="cursor-pointer font-medium text-warning-text">
                    {d.shortages.length} {d.shortages.length === 1 ? 'component' : 'components'} short
                  </summary>
                </details>
                <Table className="mt-2 hidden table-fixed print:table">
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell className="pl-0">SKU</TableHeaderCell>
                      <TableHeaderCell numeric className="pr-0">
                        Qty short
                      </TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {d.shortages.map((item) => (
                      <TableRow key={item.sku}>
                        <TableCell className="break-all pl-0 font-key">{item.sku}</TableCell>
                        <TableCell numeric className="pr-0 font-medium">
                          {number(item.qty)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              !d.unknown && <p className={note}>{d.remaining ? 'No shortages' : 'No open demand'}</p>
            )}
            {d.unknown > 0 && <p className={note}>Material coverage incomplete</p>}
          </div>
        </Panel>
      </div>
    </div>
  );
}

export function LiveProductionTab({ data }: { data: Dashboard }) {
  const production = useProduction(data);
  return <ProductionTab data={production.data ?? data} />;
}

export function ProductionTab({ data }: { data: Dashboard }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [presenting, setPresenting] = useState(false);
  function view(meeting: boolean) {
    return (
      <div
        data-production-report={meeting ? undefined : ''}
        className="production-view text-fg mx-auto w-full max-w-[1240px] px-4 py-4 sm:px-6 sm:py-5"
      >
        <header
          className={cn(
            'mb-4 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 print:flex',
            meeting ? 'flex' : 'hidden',
          )}
        >
          <h1 className="text-xl font-semibold tracking-tight">{data.key} · Production</h1>
          <span className={note}>{date(data.today)}</span>
        </header>
        <Metrics
          data={data}
          actions={
            <div className="flex flex-wrap justify-end gap-1.5 print:hidden">
              <Button size="sm" variant="secondary" onClick={() => window.print()}>
                <Printer aria-hidden className="size-4" />
                <span className="max-sm:sr-only">Print report</span>
              </Button>
              <Button
                size="sm"
                variant={meeting ? 'secondary' : 'primary'}
                onClick={() => {
                  if (meeting) {
                    dialog.current?.close();
                    return;
                  }
                  setPresenting(true);
                  dialog.current?.showModal();
                }}
              >
                {meeting ? (
                  <X aria-hidden className="size-4" />
                ) : (
                  <Presentation aria-hidden className="size-4" />
                )}
                {meeting ? 'Exit presentation' : 'Present'}
              </Button>
            </div>
          }
        />
      </div>
    );
  }
  return (
    <>
      <style>{`
        .production-view { --dash-data: var(--chart-1); }
        .production-shortages details[open] + table { display: table }
        @media print {
          @page { margin: 10mm }
          html, body { height: auto !important; overflow: visible !important; font-size: 11px; }
          body *:has([data-production-report]) { display: contents !important; }
          body *:not(:has([data-production-report])):not([data-production-report], [data-production-report] *) { display: none !important; }
          dialog::backdrop { display: none !important; }
          [data-production-report] { padding: 0; print-color-adjust: exact; color-scheme: light; }
          [data-production-report] section > header { padding-block: 6px; }
          [data-production-report] section { break-inside: avoid; }
          [data-production-report] tr { break-inside: avoid; }
        }
      `}</style>
      {view(false)}
      <dialog
        ref={dialog}
        onKeyDown={(event) => event.stopPropagation()}
        aria-label="Production presentation"
        onClose={() => setPresenting(false)}
        className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-auto overscroll-contain bg-app p-0 backdrop:bg-app"
      >
        {presenting && view(true)}
      </dialog>
    </>
  );
}
