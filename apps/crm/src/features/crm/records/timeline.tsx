'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  EmptyState,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
  labelColorStyle,
  toLabelColor,
} from '@/components/ui';
import { routes } from '@/features/shell/routes';
import type { TimelineEntryDto } from '@/server/services/crm-contracts';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import { formatDay, relativeDay } from '../lib/format';
import { mergeWarehouseTimeline, type RecordTimelineRow } from '../lib/wms-activity';
import { activityIcon } from './activity-composer';
import { WarehouseDetails, WarehouseHeadline, WarehouseMark } from './warehouse-entry';

type Filter = 'all' | 'upcoming' | 'call' | 'email' | 'meeting' | 'notes' | 'warehouse';

const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'call', label: 'Calls' },
  { value: 'email', label: 'Emails' },
  { value: 'meeting', label: 'Meetings' },
  { value: 'notes', label: 'Notes & updates' },
];

/** Shown only when the record has warehouse activity to offer (WMS entitled and linked). */
const WAREHOUSE_FILTER: { value: Filter; label: string } = { value: 'warehouse', label: 'Warehouse' };

export function matchesTimelineFilter(entry: TimelineEntryDto, filter: Filter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'upcoming':
      return entry.upcoming;
    case 'meeting':
      return entry.kind === 'meeting' || entry.kind === 'demo';
    case 'notes':
      return entry.kind === 'update' || entry.kind === 'note' || entry.kind === 'task';
    case 'warehouse':
      return false;
    default:
      return entry.kind === filter;
  }
}

/** Warehouse orders show under All and Warehouse only. */
function matchesRow(row: RecordTimelineRow, filter: Filter): boolean {
  if (row.type === 'warehouse') return filter === 'all' || filter === 'warehouse';
  return matchesTimelineFilter(row.entry, filter);
}

/**
 * Merged activity + updates timeline with type filters and day grouping. `warehouse` (orders of
 * the linked WMS client) is woven into the history by time and adds a Warehouse filter; leave it
 * undefined when the org has no WMS or the account is not linked.
 */
export function Timeline({
  entries,
  orgSlug,
  warehouse,
}: {
  readonly entries: readonly TimelineEntryDto[];
  readonly orgSlug: string;
  readonly warehouse?: readonly WmsOrderActivityDto[];
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const filters = useMemo(() => (warehouse ? [...FILTERS, WAREHOUSE_FILTER] : FILTERS), [warehouse]);
  const rows = useMemo(() => mergeWarehouseTimeline(entries, warehouse ?? []), [entries, warehouse]);
  const visible = useMemo(() => rows.filter((row) => matchesRow(row, filter)), [rows, filter]);
  const counts = useMemo(
    () =>
      Object.fromEntries(
        filters.map((option) => [option.value, rows.filter((row) => matchesRow(row, option.value)).length]),
      ),
    [filters, rows],
  );
  // Design-system Tabs (Radix): roving tabindex, ←/→/Home/End, tab ↔ tabpanel wiring.
  return (
    <Tabs
      value={filter}
      onValueChange={(value) => setFilter(value as Filter)}
      className="flex flex-col gap-4"
      data-testid="crm-timeline"
    >
      <div className="-mx-1 overflow-x-auto px-1 pb-0.5">
        <TabsList variant="pill" aria-label="Filter timeline">
          {filters.map((option) => (
            <TabsTrigger
              key={option.value}
              value={option.value}
              variant="pill"
              className="shrink-0"
              data-testid={`crm-timeline-tab-${option.value}`}
            >
              {option.label}
              <span className="text-xs tabular-nums opacity-75">{counts[option.value]}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {filters.map((option) => (
        <TabsContent key={option.value} value={option.value}>
          {option.value === filter ? (
            <TimelineList total={rows.length} visible={visible} orgSlug={orgSlug} />
          ) : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function TimelineList({
  total,
  visible,
  orgSlug,
}: {
  readonly total: number;
  readonly visible: readonly RecordTimelineRow[];
  readonly orgSlug: string;
}) {
  return (
    <>
      {visible.length === 0 ? (
        <EmptyState
          size="sm"
          illustration="inbox"
          title={total === 0 ? 'No activity yet' : 'Nothing matches this filter'}
          description={
            total === 0 ? 'Log the first call, email or meeting to start the history.' : 'Try another filter.'
          }
        />
      ) : (
        <ol className="relative flex flex-col" aria-label="Activity timeline">
          <span aria-hidden className="absolute top-2 bottom-2 left-[15px] w-px bg-border-subtle" />
          {visible.map((row, index) => {
            const upcoming = row.type === 'crm' && row.entry.upcoming;
            const previous = visible[index - 1];
            const showDivider =
              index === 0 || upcoming !== (previous?.type === 'crm' && previous.entry.upcoming);
            return (
              <li key={row.key} className="relative flex flex-col">
                {showDivider ? (
                  <span className="relative z-[1] mb-2 ml-9 text-xs font-semibold text-fg-muted ">
                    {upcoming ? 'Upcoming' : 'History'}
                  </span>
                ) : null}
                {row.type === 'crm' ? (
                  <TimelineRow entry={row.entry} orgSlug={orgSlug} />
                ) : (
                  <WarehouseRow order={row.order} />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

function WarehouseRow({ order }: { readonly order: WmsOrderActivityDto }) {
  const day = order.at.slice(0, 10);
  return (
    <div className="group flex gap-3 pb-4" data-testid="crm-timeline-wms-order">
      <WarehouseMark />
      <div className="min-w-0 flex-1 rounded-md border border-transparent px-2 py-1 transition-colors duration-[var(--duration-fast)] group-hover:border-border-subtle group-hover:bg-sunken">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <WarehouseHeadline order={order} />
          <time
            dateTime={order.at}
            title={formatDay(day)}
            className="shrink-0 text-xs tabular-nums text-fg-muted"
          >
            {relativeDay(day)}
          </time>
        </div>
        <WarehouseDetails order={order} />
      </div>
    </div>
  );
}

function TimelineRow({ entry, orgSlug }: { readonly entry: TimelineEntryDto; readonly orgSlug: string }) {
  const color = toLabelColor(entry.typeLabel?.color ?? (entry.source === 'update' ? 'gray' : 'blue'));
  const pending = entry.id.startsWith('pending:');
  const day = entry.at.slice(0, 10);
  return (
    <div className={cn('group flex gap-3 pb-4', pending && 'opacity-60')} aria-busy={pending || undefined}>
      <span
        style={labelColorStyle(color)}
        className="relative z-[1] mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--lc-subtle)] text-[var(--lc-text)] ring-4 ring-[var(--surface-panel)]"
      >
        {activityIcon(entry.typeLabel?.name ?? entry.kind)}
      </span>
      <div className="min-w-0 flex-1 rounded-md border border-transparent px-2 py-1 transition-colors duration-[var(--duration-fast)] group-hover:border-border-subtle group-hover:bg-sunken">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          {entry.boardId && !pending ? (
            <Link
              href={routes.item(orgSlug, entry.boardId, entry.itemId)}
              title={entry.title}
              className="min-w-0 truncate rounded-sm text-base font-medium text-fg outline-none hover:text-primary-text hover:underline focus-visible:outline-2 focus-visible:outline-focus"
            >
              {entry.title}
            </Link>
          ) : (
            <span className="min-w-0 truncate text-base font-medium text-fg" title={entry.title}>
              {entry.title}
            </span>
          )}
          <time
            dateTime={entry.at}
            title={formatDay(day)}
            className="shrink-0 text-xs tabular-nums text-fg-muted"
          >
            {pending ? 'Saving…' : relativeDay(day)}
          </time>
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary">
          {entry.typeLabel ? <span>{entry.typeLabel.name}</span> : <span>Update</span>}
          {entry.status ? (
            <span
              style={labelColorStyle(toLabelColor(entry.status.color))}
              className="inline-flex h-[18px] items-center rounded-sm bg-[var(--lc-subtle)] px-1.5 font-semibold text-[var(--lc-text)]"
            >
              {entry.status.name}
            </span>
          ) : null}
          {entry.author ? <span>by {entry.author.name}</span> : null}
          {entry.relatedTo.length > 0 ? (
            <span className="truncate text-fg-muted">
              · {entry.relatedTo.map((ref) => ref.name).join(', ')}
            </span>
          ) : null}
        </div>
        {entry.body ? (
          <p className="mt-1.5 line-clamp-3 text-sm whitespace-pre-line text-fg-secondary">{entry.body}</p>
        ) : null}
      </div>
    </div>
  );
}
