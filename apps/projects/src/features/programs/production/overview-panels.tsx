'use client';
/**
 * The Production overview (the default Production page): headline progress, work order counts,
 * finished goods, today's plan against output, completion against the target, day by day charts
 * for the picked range, work order progress, deadlines, materials, capacity and alerts.
 */
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Panel } from '@/components/layout/page';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui/table';
import { cn, ProgressBar } from '@/components/ui';
import { routes } from '@/lib/routes';
import type { getProduction } from '@/server/domain/programs/production';
import { DailyChart } from './daily-chart';
import { WorkOrderBar } from './work-order-bits';

export type Dashboard = Awaited<ReturnType<typeof getProduction>>;
export const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });
export const date = (value: string) =>
  new Date(value + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const shortDate = (value: string) =>
  new Date(value + 'T00:00:00Z').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
export const note = 'text-xs text-fg-muted';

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

function Stat({
  label,
  value,
  detail,
  tone,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly detail?: ReactNode;
  readonly tone?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className={note}>{label}</dt>
      <dd className={cn('text-xl font-semibold tracking-tight text-fg', tone)}>{value}</dd>
      {detail ? <dd className={note}>{detail}</dd> : null}
    </div>
  );
}

function Progress({ data: d, actions }: { data: Dashboard; actions: ReactNode }) {
  const percent = d.planned ? (100 * d.fulfilled) / d.planned : null;
  return (
    <Panel title="Progress" action={actions}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <strong className="text-4xl font-semibold tracking-tight text-fg">
            {percent === null ? 'No plan' : percent.toFixed(1) + '%'}
          </strong>
          <p className="text-base">
            <strong>{number(d.fulfilled)}</strong> of {number(d.planned)} {d.unit}
          </p>
        </div>
        <ProgressBar className="[&>div]:h-3" value={percent ?? 0} label="Cumulative production progress" />
        <dl className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-6 gap-y-3 border-t border-border-subtle pt-3">
          <Stat label="Ordered" value={number(d.planned)} />
          <Stat label="Completed" value={number(d.fulfilled)} />
          <Stat label="Remaining" value={number(d.remaining)} />
          <Stat label="Open work orders" value={d.counts.open} />
          <Stat label="Completed work orders" value={d.counts.completed} />
          <Stat label="On hold" value={d.counts.held} tone={d.counts.held ? 'text-danger-text' : undefined} />
        </dl>
        {d.built > d.fulfilled && <p className={note}>{number(d.built)} produced, more than ordered</p>}
      </div>
    </Panel>
  );
}

function Today({ data: d }: { data: Dashboard }) {
  const percent = d.todayPlanned > 0 ? (100 * d.todayActual) / d.todayPlanned : null;
  return (
    <Panel title="Today">
      <div className="flex items-baseline justify-between gap-2">
        <strong className="text-2xl font-semibold">{number(d.todayActual)}</strong>
        <span className="text-sm text-fg-secondary">of {number(d.todayPlanned)} planned</span>
      </div>
      {percent !== null ? (
        <ProgressBar className="mt-2" value={percent} label="Today's output against the plan" />
      ) : (
        <p className={cn(note, 'mt-2')}>Nothing planned today</p>
      )}
    </Panel>
  );
}

function Completion({ data: d }: { data: Dashboard }) {
  const complete = d.builds > 0 && d.finished === d.builds && !d.short;
  const risk =
    d.held ||
    d.holds > 0 ||
    d.short ||
    d.shortages.length > 0 ||
    Boolean(
      d.deadline && ((d.projected && d.projected > d.deadline) || (!complete && d.deadline <= d.today)),
    );
  return (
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
  );
}

function FinishedGoods({ data: d }: { data: Dashboard }) {
  const goods = d.goods;
  return (
    <Panel title="Finished goods">
      {goods && goods.linked > 0 ? (
        <dl className="grid grid-cols-3 gap-3">
          <Stat label="On hand" value={number(goods.onHand)} />
          <Stat label="Available" value={number(goods.available)} />
          <Stat
            label="Owed to orders"
            value={number(goods.demand)}
            tone={goods.demand > goods.available ? 'text-warning-text' : undefined}
          />
        </dl>
      ) : (
        <p className={note}>
          {goods ? 'No variant is linked to a warehouse kit' : 'Warehouse stock is not available'}
        </p>
      )}
      {goods && goods.missing > 0 && goods.linked > 0 ? (
        <p className={cn(note, 'mt-2')}>
          {goods.missing} {goods.missing === 1 ? 'variant has' : 'variants have'} no warehouse kit
        </p>
      ) : null}
    </Panel>
  );
}

function Charts({ data: d }: { data: Dashboard }) {
  const points = d.series.map((day) => ({ day: day.day, muted: !day.working }));
  return (
    <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
      <Panel title="Daily output" action={<span className={note}>{d.unit}</span>}>
        <DailyChart
          label="Daily output"
          unit={d.unit}
          today={d.today}
          series={[{ name: 'Output', color: 'var(--chart-1)' }]}
          points={d.series.map((day, i) => ({ ...points[i]!, values: [day.actual] }))}
        />
      </Panel>
      <Panel title="Planned and actual" action={<span className={note}>{d.unit}</span>}>
        <DailyChart
          label="Planned and actual output"
          unit={d.unit}
          today={d.today}
          series={[
            { name: 'Planned', color: 'var(--chart-5)' },
            { name: 'Actual', color: 'var(--chart-1)' },
          ]}
          points={d.series.map((day, i) => ({ ...points[i]!, values: [day.planned, day.actual] }))}
        />
      </Panel>
    </div>
  );
}

function Orders({ data: d }: { data: Dashboard }) {
  return (
    <Panel
      title="Work order progress"
      action={
        <Link
          href={routes.production(d.key, 'work-orders')}
          className="text-sm font-medium text-fg-link hover:underline print:hidden"
        >
          All {d.openOrders} open
        </Link>
      }
      bodyClassName="p-0"
    >
      {d.orders.length === 0 ? (
        <p className={cn(note, 'p-4')}>No open work orders</p>
      ) : (
        <ul>
          {d.orders.map((order) => (
            <li key={order.id} className="border-b border-border-subtle px-4 py-2.5 last:border-b-0">
              <Link
                href={`${routes.production(d.key, 'work-orders')}?open=${encodeURIComponent(order.id)}`}
                className="block space-y-1 rounded-sm outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="truncate font-medium">
                    {order.number}
                    {order.variantName ? <span className="text-fg-muted"> · {order.variantName}</span> : null}
                  </span>
                  <span className="shrink-0 text-fg-secondary">
                    {number(order.completed)} of {number(order.ordered)}
                  </span>
                </span>
                <WorkOrderBar order={order} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Deadlines({ data: d }: { data: Dashboard }) {
  return (
    <Panel title="Upcoming deadlines" bodyClassName="p-0">
      {d.deadlines.length === 0 ? (
        <p className={cn(note, 'p-4')}>Nothing due in the next 14 days</p>
      ) : (
        <ul>
          {d.deadlines.map((order) => (
            <li
              key={order.id}
              className="flex items-baseline justify-between gap-3 border-b border-border-subtle px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{order.number}</span>
                <span className={note}>
                  {number(order.remaining)} {d.unit} left
                </span>
              </span>
              <span
                className={cn(
                  'shrink-0 text-right',
                  order.late ? 'font-semibold text-danger-text' : 'text-fg',
                )}
              >
                <time dateTime={order.dueDate}>{shortDate(order.dueDate)}</time>
                <span className={cn(note, 'block')}>
                  {order.late ? 'Late' : order.hasCustomerDate ? 'Customer date' : 'Build date'}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const MATERIAL_TEXT = {
  ready: { label: 'Ready', tone: 'text-success-text' },
  short: { label: 'Short', tone: 'text-danger-text' },
  unknown: { label: 'Unknown', tone: 'text-fg-muted' },
} as const;

function Materials({ data: d }: { data: Dashboard }) {
  return (
    <Panel title="Material readiness">
      {d.materials.length === 0 ? (
        <p className={note}>{d.remaining ? 'Material coverage incomplete' : 'No open demand'}</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {d.materials.map((item) => (
            <li key={item.variantId ?? item.name} className="flex justify-between gap-2">
              <span className="truncate">{item.name}</span>
              <span className={cn('shrink-0 font-medium', MATERIAL_TEXT[item.state].tone)}>
                {MATERIAL_TEXT[item.state].label}
                {item.state === 'short' ? ` · ${item.short} ${item.short === 1 ? 'part' : 'parts'}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {d.shortages.length ? (
        <div className="production-shortages mt-3">
          <details>
            <summary className="cursor-pointer text-sm font-medium text-warning-text">
              {d.shortages.length} {d.shortages.length === 1 ? 'component' : 'components'} short
            </summary>
          </details>
          <Table scroll={false} className="mt-2 hidden table-fixed print:table">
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
      ) : null}
      {d.unknown > 0 && d.materials.length > 0 && (
        <p className={cn(note, 'mt-2')}>Material coverage incomplete</p>
      )}
    </Panel>
  );
}

function Capacity({ data: d }: { data: Dashboard }) {
  const load = d.capacity > 0 && d.hours !== null ? (100 * d.hours) / d.capacity : null;
  const ahead = d.series.filter((day) => day.day >= d.today);
  return (
    <Panel
      title="Capacity"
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
          {ahead.length > 1 && (
            <DailyChart
              label="Planned hours"
              unit="hours"
              today={d.today}
              height={72}
              limit={d.capacity}
              limitLabel="Daily capacity"
              series={[{ name: 'Planned hours', color: 'var(--chart-1)' }]}
              points={ahead.map((day) => ({ day: day.day, values: [day.hours], muted: !day.working }))}
            />
          )}
        </div>
      ) : (
        <p className={note}>{d.hours === null ? 'Missing standard times' : 'Daily capacity not set'}</p>
      )}
    </Panel>
  );
}

function Alerts({ data: d }: { data: Dashboard }) {
  return (
    <Panel title="Alerts">
      {d.alerts.length === 0 ? (
        <p className={note}>Nothing needs attention</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {d.alerts.map((alert) => (
            <li key={alert.id} className={alert.tone === 'risk' ? 'text-danger-text' : 'text-warning-text'}>
              {alert.text}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function Metrics({
  data: d,
  actions,
  toolbar,
}: {
  data: Dashboard;
  actions: ReactNode;
  toolbar?: ReactNode;
}) {
  return (
    <div className="space-y-4 tabular-nums">
      {toolbar}
      <div className="grid gap-4 lg:grid-cols-[1.65fr_1fr] print:grid-cols-[1.65fr_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <Progress data={d} actions={actions} />
          <Charts data={d} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Today data={d} />
          <Completion data={d} />
          <FinishedGoods data={d} />
          <Alerts data={d} />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3 print:grid-cols-3">
        <div className="lg:col-span-2 print:col-span-2">
          <Orders data={d} />
        </div>
        <Deadlines data={d} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2">
        <Materials data={d} />
        <Capacity data={d} />
      </div>
      <Schedule data={d} />
    </div>
  );
}
