'use client';
/** /archive: archived boards, groups and items, with open and restore. Archived things never expire. */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Archive, ArrowUpRight, Layers, LayoutGrid, RotateCcw, Rows3, X } from 'lucide-react';
import {
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  SearchInput,
  Select,
  ToggleGroup,
  Tooltip,
  cn,
  toast,
} from '@/components/ui';
import { useOrg } from '@/features/shell/org-context';
import { routes } from '@/features/shell/routes';
import type { ArchiveEntryDto, TrashType } from '@/server/services/admin-contracts';
import { useArchive, useRestoreFromArchive } from '../api';
import { filterTrash, formatDateTime, pluralize, relativeTime, trashBoards, trashKey } from '../format';
import {
  ErrorPanel,
  PageTitle,
  SettingsCard,
  SortableHeader,
  TABLE_CELL,
  TABLE_HEAD,
  TABLE_ROW,
  TableSkeleton,
  useTableSort,
} from '../ui';

const TYPE_ICON = { board: LayoutGrid, group: Layers, item: Rows3 } as const;
const TYPE_LABEL = { board: 'Board', group: 'Group', item: 'Item' } as const;

type ArchiveSortKey = 'name' | 'archived';

const ARCHIVE_SORT: Readonly<Record<ArchiveSortKey, (entry: ArchiveEntryDto) => string | number | null>> = {
  name: (entry) => entry.name,
  archived: (entry) => Date.parse(entry.archivedAt),
};

/** Row actions appear on hover / keyboard focus, and always on touch screens or when selected. */
const ROW_ACTIONS =
  'inline-flex gap-1 opacity-0 transition-opacity duration-[var(--duration-fast)] ease-out group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100';

/** Where an entry opens: the board (it shows an "archived" banner), or the board with the item panel. */
function entryHref(orgSlug: string, entry: ArchiveEntryDto): string {
  return entry.type === 'item'
    ? routes.item(orgSlug, entry.boardId, entry.id)
    : routes.board(orgSlug, entry.boardId);
}

export function ArchivePage() {
  const { org } = useOrg();
  const archive = useArchive();
  const restore = useRestoreFromArchive();
  const [q, setQ] = useState('');
  const [type, setType] = useState<'all' | TrashType>('all');
  const [boardId, setBoardId] = useState<string>('all');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const all = useMemo(() => archive.data ?? [], [archive.data]);
  const filteredList = useMemo(() => filterTrash(all, { q, type, boardId }), [all, q, type, boardId]);
  const {
    sorted: list,
    sort,
    toggle: toggleSort,
  } = useTableSort(filteredList, ARCHIVE_SORT, { key: 'archived', direction: 'desc' });
  const boards = useMemo(() => trashBoards(all), [all]);
  const counts = useMemo(
    () => ({
      all: all.length,
      board: all.filter((entry) => entry.type === 'board').length,
      group: all.filter((entry) => entry.type === 'group').length,
      item: all.filter((entry) => entry.type === 'item').length,
    }),
    [all],
  );
  const chosen = list.filter((entry) => selected.has(trashKey(entry)));
  const restorable = chosen.filter((entry) => entry.canRestore);
  const allChosen = list.length > 0 && chosen.length === list.length;
  const filtered = q !== '' || type !== 'all' || boardId !== 'all';

  const doRestore = (entries: readonly ArchiveEntryDto[]) => {
    restore.mutate(
      { entries: entries.map((entry) => ({ type: entry.type, id: entry.id })) },
      {
        onSuccess: (result) => {
          setSelected(new Set());
          if (result.done.length > 0) {
            const first = entries.find((entry) => entry.id === result.done[0]?.id);
            toast.success(
              result.done.length === 1 && first
                ? `“${first.name}” restored`
                : `${pluralize(result.done.length, 'entry', 'entries')} restored`,
              first && first.type !== 'board' ? `Back on ${first.boardName}` : undefined,
            );
          }
          if (result.failed.length > 0) {
            toast.error(
              `${pluralize(result.failed.length, 'entry', 'entries')} not restored`,
              result.failed[0]?.reason,
            );
          }
        },
      },
    );
  };

  const reset = () => {
    setQ('');
    setType('all');
    setBoardId('all');
  };

  return (
    <div className="h-full overflow-y-auto bg-app" data-testid="archive-page">
      <div className="mx-auto flex max-w-[1120px] flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8">
        <PageTitle title="Archive" icon={<Archive />} />

        <p className="text-sm text-fg-secondary">
          Archived boards, groups and items are hidden from your boards and search but kept as they were.
          Restore puts them back where they came from. Deleted things are in the{' '}
          <Link
            href={routes.trash(org.slug)}
            className="font-medium text-fg-link hover:underline focus-visible:outline-2 focus-visible:outline-focus"
          >
            trash
          </Link>
          .
        </p>

        <SettingsCard padded={false} testId="archive-card">
          {archive.isSuccess && all.length === 0 ? null : (
            <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-3 sm:px-5">
              <SearchInput
                value={q}
                onValueChange={setQ}
                placeholder="Search the archive"
                containerClassName="w-full sm:w-64"
                aria-label="Search the archive"
                data-testid="archive-search"
              />
              <ToggleGroup<'all' | TrashType>
                label="Filter by type"
                size="sm"
                value={type}
                onValueChange={setType}
                options={[
                  { value: 'all' as const, label: archive.data ? `All ${counts.all}` : 'All', count: 1 },
                  {
                    value: 'board' as const,
                    label: archive.data ? `Boards ${counts.board}` : 'Boards',
                    count: counts.board,
                  },
                  {
                    value: 'group' as const,
                    label: archive.data ? `Groups ${counts.group}` : 'Groups',
                    count: counts.group,
                  },
                  {
                    value: 'item' as const,
                    label: archive.data ? `Items ${counts.item}` : 'Items',
                    count: counts.item,
                  },
                ]
                  .filter((option) => !archive.data || option.count > 0 || option.value === type)
                  .map(({ value, label }) => ({ value, label }))}
              />
              <Select
                aria-label="Filter by board"
                className="w-full sm:ml-auto sm:w-56"
                value={boardId}
                onValueChange={setBoardId}
                options={[
                  { value: 'all', label: 'All boards' },
                  ...boards.map((board) => ({ value: board.id, label: board.name })),
                ]}
              />
            </div>
          )}

          {chosen.length > 0 ? (
            <div
              role="toolbar"
              aria-label="Bulk actions"
              data-testid="archive-bulk-bar"
              className="flex flex-wrap items-center gap-2 border-b border-border-subtle bg-primary-subtle px-4 py-2 animate-fade-in sm:px-5"
            >
              <span className="text-sm font-semibold text-primary-text">{chosen.length} selected</span>
              <Tooltip
                content={
                  restorable.length === chosen.length
                    ? `Restore ${chosen.length}`
                    : `${chosen.length - restorable.length} need more access to their board and will be skipped`
                }
              >
                <span className="inline-flex">
                  <Button
                    size="sm"
                    variant="secondary"
                    leadingIcon={<RotateCcw aria-hidden />}
                    loading={restore.isPending}
                    disabled={restorable.length === 0}
                    onClick={() => doRestore(restorable)}
                    data-testid="archive-bulk-restore"
                  >
                    {restorable.length !== chosen.length ? `Restore ${restorable.length}` : 'Restore'}
                  </Button>
                </span>
              </Tooltip>
              <IconButton
                label="Clear selection"
                icon={<X aria-hidden />}
                size="sm"
                className="ml-auto"
                onClick={() => setSelected(new Set())}
              />
            </div>
          ) : null}

          {archive.isPending ? (
            <TableSkeleton rows={6} columns={3} />
          ) : archive.isError ? (
            <ErrorPanel title="Couldn't load the archive" onRetry={() => void archive.refetch()} />
          ) : all.length === 0 ? (
            <EmptyState
              illustration="board"
              title="Nothing is archived"
              description="Archived boards, groups and items show up here."
              actions={
                <Link
                  href={routes.home(org.slug)}
                  className="text-sm font-medium text-fg-link hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  Back to home
                </Link>
              }
            />
          ) : list.length === 0 ? (
            <EmptyState
              size="sm"
              illustration="search"
              title="Nothing matches"
              description="Try another search, type or board."
              actions={
                filtered ? (
                  <Button variant="secondary" size="sm" onClick={reset}>
                    Clear filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] table-fixed text-base" data-testid="archive-table">
                <thead className="border-b border-border-subtle bg-sunken/60">
                  <tr>
                    <th className={cn(TABLE_HEAD, 'w-12 pr-0')}>
                      <Checkbox
                        aria-label="Select all"
                        checked={allChosen ? true : chosen.length > 0 ? 'indeterminate' : false}
                        onCheckedChange={(value) =>
                          setSelected(value === true ? new Set(list.map(trashKey)) : new Set())
                        }
                      />
                    </th>
                    <SortableHeader label="Name" sortKey="name" sort={sort} onSort={toggleSort} />
                    <th className={cn(TABLE_HEAD, 'hidden w-[28%] md:table-cell')}>Location</th>
                    <SortableHeader
                      label="Archived"
                      sortKey="archived"
                      sort={sort}
                      onSort={toggleSort}
                      className="w-40"
                    />
                    <th className={cn(TABLE_HEAD, 'w-[168px] text-right')}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((entry) => (
                    <ArchiveRow
                      key={trashKey(entry)}
                      entry={entry}
                      href={entryHref(org.slug, entry)}
                      selected={selected.has(trashKey(entry))}
                      onSelect={(on) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (on) next.add(trashKey(entry));
                          else next.delete(trashKey(entry));
                          return next;
                        })
                      }
                      onRestore={() => doRestore([entry])}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SettingsCard>
      </div>
    </div>
  );
}

function ArchiveRow({
  entry,
  href,
  selected,
  onSelect,
  onRestore,
}: {
  readonly entry: ArchiveEntryDto;
  readonly href: string;
  readonly selected: boolean;
  readonly onSelect: (on: boolean) => void;
  readonly onRestore: () => void;
}) {
  const Icon = TYPE_ICON[entry.type];
  const location = [
    entry.workspaceName,
    entry.type !== 'board' ? entry.boardName : null,
    entry.type === 'item' ? entry.groupName : null,
  ]
    .filter(Boolean)
    .join(' › ');
  return (
    <tr
      className={cn(TABLE_ROW, 'group/row', selected && 'bg-selected hover:bg-selected-hover')}
      data-testid="archive-row"
      data-type={entry.type}
    >
      <td className={cn(TABLE_CELL, 'w-10 pr-0')}>
        <Checkbox
          aria-label={`Select ${entry.name}`}
          checked={selected}
          onCheckedChange={(value) => onSelect(value === true)}
        />
      </td>
      <td className={TABLE_CELL}>
        <Link
          href={href}
          className="flex min-w-0 items-center gap-2.5 rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-icon">
            <Icon aria-hidden className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium text-fg hover:underline" title={entry.name}>
              {entry.name}
            </span>
            <span className="block text-xs text-fg-muted">
              {TYPE_LABEL[entry.type]}
              {entry.itemCount !== null ? ` · ${pluralize(entry.itemCount, 'item')}` : ''}
            </span>
          </span>
        </Link>
      </td>
      <td className={cn(TABLE_CELL, 'hidden max-w-[300px] text-sm text-fg-secondary md:table-cell')}>
        <span className="block truncate">{location || 'None'}</span>
      </td>
      <td
        className={cn(TABLE_CELL, 'text-sm whitespace-nowrap text-fg-secondary')}
        title={formatDateTime(entry.archivedAt)}
      >
        <span className="block text-fg">{relativeTime(entry.archivedAt)}</span>
        <span className="block text-xs text-fg-muted">
          {entry.archivedBy ? `by ${entry.archivedBy.name}` : 'Archived'}
        </span>
      </td>
      <td className={cn(TABLE_CELL, 'text-right whitespace-nowrap')}>
        <span className={cn(ROW_ACTIONS, selected && 'opacity-100')} data-testid="archive-row-actions">
          {entry.canRestore ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<RotateCcw aria-hidden />}
              onClick={onRestore}
              data-testid="archive-restore"
            >
              Restore
            </Button>
          ) : (
            <Tooltip
              content={
                entry.type === 'board'
                  ? 'Only the board owner or an admin can restore a board'
                  : 'You need edit access to this board to restore it'
              }
            >
              <span
                className="inline-flex rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
                tabIndex={0}
              >
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<RotateCcw aria-hidden />}
                  disabled
                  data-testid="archive-restore"
                >
                  Restore
                </Button>
              </span>
            </Tooltip>
          )}
          <Tooltip content="Open">
            <Link
              href={href}
              aria-label={`Open ${entry.name}`}
              className="inline-flex size-7 items-center justify-center rounded-sm text-icon hover:bg-hover hover:text-icon-strong focus-visible:outline-2 focus-visible:outline-focus"
            >
              <ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </Tooltip>
        </span>
      </td>
    </tr>
  );
}
