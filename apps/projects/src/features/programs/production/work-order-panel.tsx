'use client';
/**
 * The side panel of one work order: quantities, dates, daily history, materials, lots, transfers,
 * holds and exceptions, activity and its builds. Planners can change the number, hold and customer date.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { DrawerContent, Drawer, ProgressBar, Skeleton, cn } from '@/components/ui';
import { usePeopleMap } from '@/lib/hooks/use-people';
import { useWorkOrder } from '@/lib/hooks/use-programs';
import { describeProgramActivity } from '@/lib/activity-text';
import { routes } from '@/lib/routes';
import type { WorkOrderDetailDTO } from '@/server/domain/programs/work-orders';
import { StatusText, percentText, toneText } from './work-order-bits';
import { WorkOrderEditor } from './work-order-editor';

const number = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 3 });
const day = (value: string) =>
  new Date(value.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const stamp = (value: string) =>
  new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

export function WorkOrderPanel({
  programKey,
  id,
  onClose,
  onMoved,
}: {
  readonly programKey: string;
  readonly id: string | null;
  readonly onClose: () => void;
  readonly onMoved: (id: string) => void;
}) {
  const query = useWorkOrder(programKey, id);
  const data = query.data;
  return (
    <Drawer open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent
        width={560}
        modal={false}
        title={data?.row.number ?? 'Work order'}
        description={data ? <StatusText order={data.row} /> : undefined}
      >
        {query.isError ? (
          <p className="p-4 text-sm text-danger-text">
            {"Couldn't load this work order. It may have changed."}
          </p>
        ) : !data ? (
          <div className="space-y-3 p-4">
            <Skeleton height={16} width="60%" />
            <Skeleton height={64} />
            <Skeleton height={120} />
          </div>
        ) : (
          <Detail key={data.row.id} data={data} onMoved={onMoved} />
        )}
      </DrawerContent>
    </Drawer>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="border-t border-border-subtle px-4 py-3">
      <h3 className="mb-2 text-sm font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}

function Fact({
  label,
  value,
  tone,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5 text-sm">
      <dt className="text-fg-muted">{label}</dt>
      <dd className={cn('text-right font-medium text-fg', tone)}>{value}</dd>
    </div>
  );
}

const muted = 'text-sm text-fg-muted';

function Detail({
  data,
  onMoved,
}: {
  readonly data: WorkOrderDetailDTO;
  readonly onMoved: (id: string) => void;
}) {
  const { row, unit } = data;
  const late = Boolean(data.projected && row.hasCustomerDate && data.projected > row.dueDate);
  return (
    <div className="tabular-nums">
      <div className="space-y-2 px-4 pt-1 pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <strong className={cn('text-2xl font-semibold', toneText(row.tone))}>
            {percentText(row.percent)}
          </strong>
          <span className="text-sm text-fg-secondary">
            {number(row.completed)} of {number(row.ordered)} {unit}
          </span>
        </div>
        <ProgressBar value={row.percent} label={`${row.number} progress`} />
      </div>
      <Section title="Quantities">
        <dl>
          <Fact label="Original order" value={number(row.ordered)} />
          <Fact label="Prior production" value={number(row.prior)} />
          <Fact label="Newly recorded" value={number(row.newQty)} />
          <Fact label="Remaining" value={number(row.remaining)} />
        </dl>
      </Section>
      <Section title="Line and dates">
        <dl>
          <Fact
            label="Production line"
            value={data.mixedLines ? 'Several lines' : (data.line?.name ?? 'Not assigned')}
          />
          <Fact label="Customer deadline" value={row.hasCustomerDate ? day(row.dueDate) : 'Not set'} />
          <Fact
            label="Projected completion"
            value={row.remaining <= 0 ? 'Complete' : data.projected ? day(data.projected) : 'No estimate'}
            tone={late ? 'text-danger-text' : undefined}
          />
          <Fact
            label="Planned build dates"
            value={
              row.startDate === row.endDate
                ? day(row.startDate)
                : `${day(row.startDate)} to ${day(row.endDate)}`
            }
          />
        </dl>
      </Section>
      {data.canPlan && (
        <Section title="Change">
          <WorkOrderEditor key={`${data.row.id}:${data.row.buildIds.join()}`} data={data} onMoved={onMoved} />
        </Section>
      )}
      <Section title="Holds and exceptions">
        {data.exceptions.length === 0 ? (
          <p className={muted}>None</p>
        ) : (
          <ul className="space-y-1 text-sm text-warning-text">
            {data.exceptions.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Daily production">
        {data.history.length === 0 ? (
          <p className={muted}>Nothing logged yet</p>
        ) : (
          <ul className="max-h-56 overflow-y-auto text-sm">
            {data.history.map((entry) => (
              <li
                key={entry.day}
                className="flex justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0"
              >
                <time dateTime={entry.day} className="text-fg-secondary">
                  {day(entry.day)}
                </time>
                <span className="font-medium">
                  {number(entry.qty)}
                  {entry.scrap > 0 ? (
                    <span className="text-fg-muted"> · {number(entry.scrap)} scrap</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Materials">
        <Materials data={data} />
      </Section>
      <Section title="Inventory lots">
        {data.lots === null ? (
          <p className={muted}>Warehouse stock is not available</p>
        ) : data.lots.length === 0 ? (
          <p className={muted}>No stock of this kit</p>
        ) : (
          <ul className="text-sm">
            {data.lots.map((lot) => (
              <li
                key={lot.lot ?? 'none'}
                className="flex justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0"
              >
                <span>
                  {lot.lot ?? 'No lot'}
                  {lot.expiry ? <span className="text-fg-muted"> · expires {day(lot.expiry)}</span> : null}
                </span>
                <span className="font-medium">
                  {number(lot.onHand)} on hand
                  {lot.allocated > 0 ? (
                    <span className="text-fg-muted"> · {number(lot.allocated)} held for orders</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Recent moves of this kit">
        <Transfers data={data} />
      </Section>
      <Section title="Builds">
        <ul className="text-sm">
          {data.builds.map((build) => (
            <li
              key={build.id}
              className="flex justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0"
            >
              <Link
                href={routes.build(data.key, Number(build.key.slice(build.key.lastIndexOf('-') + 1)))}
                className="min-w-0 truncate font-medium text-fg-link hover:underline"
              >
                {build.key} · {day(build.buildDate)}
              </Link>
              <span className="shrink-0 text-fg-secondary">
                {number(build.priorQty + build.builtQty)} of {number(build.plannedQty)} ·{' '}
                {build.held ? 'On hold' : build.statusName}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Activity">
        <Activity data={data} />
      </Section>
    </div>
  );
}

function Materials({ data }: { readonly data: WorkOrderDetailDTO }) {
  const m = data.materials;
  if (m.state === 'unknown') return <p className={muted}>Material coverage incomplete</p>;
  if (m.state === 'ready') return <p className="text-sm font-medium text-success-text">Ready</p>;
  return (
    <ul className="text-sm">
      {m.components.map((c) => (
        <li
          key={c.component.sku}
          className="flex justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0"
        >
          <span className="min-w-0 truncate">
            <span className="font-key">{c.component.sku}</span>
            <span className="text-fg-muted"> · {c.component.name}</span>
          </span>
          <span className="shrink-0 font-medium text-danger-text">{c.short} short</span>
        </li>
      ))}
    </ul>
  );
}

function Transfers({ data }: { readonly data: WorkOrderDetailDTO }) {
  if (data.transfers === null) return <p className={muted}>Warehouse moves are not available</p>;
  return (
    <>
      {data.linkedOrders.length > 0 && (
        <p className="mb-2 text-sm text-fg-secondary">
          Warehouse work orders:{' '}
          {data.linkedOrders.map((order, index) => (
            <span key={order.id}>
              {index > 0 ? ' · ' : ''}
              {order.url ? (
                <a href={order.url} className="font-medium text-fg-link hover:underline">
                  {order.title}
                </a>
              ) : (
                order.title
              )}
            </span>
          ))}
        </p>
      )}
      {data.transfers.length === 0 ? (
        <p className={muted}>No moves yet</p>
      ) : (
        <ul className="text-sm">
          {data.transfers.map((move) => (
            <li
              key={move.id}
              className="flex justify-between gap-3 border-b border-border-subtle py-1 last:border-b-0"
            >
              <span className="min-w-0">
                <span className="block font-medium">{move.type}</span>
                <span className="block text-xs text-fg-muted">
                  {stamp(move.at)}
                  {move.from || move.to ? ` · ${move.from ?? 'In'} to ${move.to ?? 'Out'}` : ''}
                  {move.lot ? ` · lot ${move.lot}` : ''}
                </span>
              </span>
              <span className="shrink-0 font-medium">{number(move.qty)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Activity({ data }: { readonly data: WorkOrderDetailDTO }) {
  const people = usePeopleMap();
  const lines = data.activity
    .map((event) => ({ event, text: describeProgramActivity(event) }))
    .filter((line): line is { event: (typeof data.activity)[number]; text: string } => Boolean(line.text));
  if (lines.length === 0) return <p className={muted}>No changes yet</p>;
  return (
    <ul className="space-y-1.5 text-sm">
      {lines.map(({ event, text }) => (
        <li key={event.id}>
          <span className="font-medium">
            {event.actorKind === 'user' && event.actorId
              ? (people.get(event.actorId)?.name ?? 'Someone')
              : 'KitStak'}
          </span>{' '}
          {text}
          <span className="block text-xs text-fg-muted">{stamp(event.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
