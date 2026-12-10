/** Activity log shaping: day buckets, filters and human descriptions. Pure. */
import type { ActivityDto, ColumnDto } from '@/server/services/contracts/dto';
import type { WmsOrderActivityDto } from '@/server/services/wms-link-contracts';
import { dayKey } from './format';

export interface ActivityFilter {
  /** Column key, `'name'` for renames, or null for all. */
  readonly columnKey: string | null;
  /** Actor user id, `'automation'`, `'warehouse'` (WMS orders only), or null for all. */
  readonly actorId: string | null;
}

export const NO_FILTER: ActivityFilter = { columnKey: null, actorId: null };

export function matchesFilter(entry: ActivityDto, filter: ActivityFilter): boolean {
  if (filter.columnKey && entry.columnKey !== filter.columnKey) return false;
  if (filter.actorId === 'warehouse') return false;
  if (filter.actorId === 'automation') return entry.automationId !== null;
  if (filter.actorId && entry.actorId !== filter.actorId) return false;
  return true;
}

export interface ActivityDay<T = ActivityDto> {
  readonly key: string;
  readonly entries: readonly T[];
}

/** Groups newest-first entries into local-day buckets, keeping order. */
export function groupByDay<T = ActivityDto>(
  entries: readonly T[],
  timeOf: (entry: T) => string = (entry) => (entry as ActivityDto).createdAt,
): ActivityDay<T>[] {
  const days: { key: string; entries: T[] }[] = [];
  for (const entry of entries) {
    const key = dayKey(timeOf(entry));
    const last = days[days.length - 1];
    if (last && last.key === key) last.entries.push(entry);
    else days.push({ key, entries: [entry] });
  }
  return days;
}

/** One row of the item Activity log: a CRM change or a warehouse (WMS) order. */
export type ActivityLogRow =
  | { readonly type: 'activity'; readonly at: string; readonly entry: ActivityDto }
  | { readonly type: 'warehouse'; readonly at: string; readonly order: WmsOrderActivityDto };

/** Warehouse orders only show without a column filter, for everyone or for the Warehouse filter. */
export function showsWarehouse(filter: ActivityFilter): boolean {
  return filter.columnKey === null && (filter.actorId === null || filter.actorId === 'warehouse');
}

/**
 * CRM changes (newest first) with warehouse orders (newest first) woven in by time. While older
 * changes are still to load (`hasMore`), orders older than the oldest loaded change wait for them,
 * so "Load older activity" never shows an order out of place.
 */
export function mergeWarehouseActivity(
  entries: readonly ActivityDto[],
  orders: readonly WmsOrderActivityDto[],
  hasMore: boolean,
): ActivityLogRow[] {
  const oldest = entries[entries.length - 1]?.createdAt;
  const shown = hasMore && oldest ? orders.filter((order) => order.at >= oldest) : orders;
  const rows: ActivityLogRow[] = [];
  let i = 0;
  let j = 0;
  while (i < entries.length || j < shown.length) {
    const entry = entries[i];
    const order = shown[j];
    if (entry && (!order || entry.createdAt >= order.at)) {
      rows.push({ type: 'activity', at: entry.createdAt, entry });
      i += 1;
    } else if (order) {
      rows.push({ type: 'warehouse', at: order.at, order });
      j += 1;
    }
  }
  return rows;
}

export interface ActorOption {
  readonly id: string;
  readonly name: string;
  readonly image: string | null;
}

export function distinctActors(entries: readonly ActivityDto[]): ActorOption[] {
  const seen = new Map<string, ActorOption>();
  for (const entry of entries) {
    if (entry.actorId && !seen.has(entry.actorId)) {
      seen.set(entry.actorId, {
        id: entry.actorId,
        name: entry.actorName ?? 'Unknown user',
        image: entry.actorImage,
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function readString(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : null;
}

/** Sentence fragment after the actor's name ("changed Stage", "uploaded a file"). */
export function describeActivity(
  entry: ActivityDto,
  columnsByKey: ReadonlyMap<string, ColumnDto>,
  term: string,
): string {
  const noun = term.toLowerCase();
  const column = entry.columnKey ? columnsByKey.get(entry.columnKey) : undefined;
  switch (entry.action) {
    case 'item.created':
      return `created this ${noun}`;
    case 'subitem.created':
      return 'created a subitem';
    case 'item.renamed':
      return `renamed the ${noun}`;
    case 'item.value_changed':
    case 'item.status_changed':
    case 'item.updated':
      return column ? `changed ${column.title}` : 'changed a column that was removed';
    case 'item.moved':
      return 'moved it to another group';
    case 'item.moved_board':
      return 'moved it to another board';
    case 'item.reordered':
      return 'reordered it';
    case 'item.duplicated':
      return `duplicated this ${noun}`;
    case 'item.archived':
      return `archived this ${noun}`;
    case 'item.deleted':
      return `deleted this ${noun}`;
    case 'item.restored':
      return `restored this ${noun}`;
    case 'update.created':
      return 'posted an update';
    case 'update.replied':
      return 'replied to an update';
    case 'update.deleted':
      return 'deleted an update';
    case 'file.uploaded': {
      const name = readString(entry.after, 'name');
      return name ? `uploaded ${name}` : 'uploaded a file';
    }
    case 'file.deleted': {
      const name = readString(entry.before, 'name');
      return name ? `deleted ${name}` : 'deleted a file';
    }
    default:
      return entry.action.replace(/[._]/g, ' ');
  }
}

/** Value-change entries render before → after with real cell displays. */
export function isValueChange(entry: ActivityDto): boolean {
  return (
    (entry.action === 'item.value_changed' ||
      entry.action === 'item.status_changed' ||
      entry.action === 'item.updated') &&
    entry.columnKey !== null
  );
}

/** Short quoted preview for update activity ("Sent the ROI model…"). */
export function activityPreview(entry: ActivityDto): string | null {
  return readString(entry.after, 'preview');
}
