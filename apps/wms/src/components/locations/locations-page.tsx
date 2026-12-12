'use client';

/**
 * Locations (`/locations`) on the shared grid: zone strip (drives the zone filter), New location,
 * More ▾ (generate, imports, setup); bulk Label · Replenish now · Lock · Unlock · Delete;
 * row ⋯ Show Details · Edit · Replenish now · Change Log · Delete. Replenish now (F-24) runs
 * replenishment for the selected pick faces at once.
 */
import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  Copy,
  Eye,
  History,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Settings2,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  EntityChangeLogDrawer,
  GridFetchShell,
  prefetchChangeLog,
  SpinningIcon,
  useNarrowViewport,
} from '@/components/facility/facility-shared';
import { DataGrid, GridToolbar, useGrid, type BulkAction, type RowAction } from '@/components/grid';
import { MoreActions } from '@/components/layout/more-actions';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DisabledReason } from '@/components/ui/tooltip';
import { PrintOptionsModal } from '@/components/shared/print-options-modal';
import { useApiQuery } from '@/lib/query-client';
import { LOCATION_FIELDS, LOCATIONS_GRID_KEY } from '@/lib/grid-defs/facility/locations';
import type { LocationRow } from '@/server/repositories/locations';
import {
  AvailabilityPill,
  NO_PERMISSION,
  toastBulk,
  toFilterFields,
  useAction,
  useClientOptions,
  useLookups,
  usePagePerms,
  useWarehouseOptions,
  type BulkResponse,
} from '@/components/facility/facility-shared';
import { LOCATION_COLUMNS } from './location-columns';
import { useCustomFieldColumns } from '@/components/facility/custom-field-columns';
import { LocationCardList } from './location-card-list';
import { LocationGeneratorDrawer } from './location-generator-drawer';
import { LocationWizardDrawer } from './location-wizard';
import { ZoneSummaryStrip, type ZoneCardData } from './zone-summary-strip';
import { useReplenishNow } from './use-replenish-now';

const PERMS = ['view', 'create', 'edit', 'delete', 'import_file', 'assign_capacity', 'label'] as const;

export const CAPACITY_IMPORTS = [
  { href: '/imports/product-capacity', label: 'Bulk import product capacity' },
  { href: '/imports/product-capacity-update', label: 'Bulk update product capacity' },
  { href: '/imports/lp-capacity', label: 'Bulk import LP capacity' },
  { href: '/imports/lp-capacity-update', label: 'Bulk update LP capacity' },
] as const;

const LOCATION_IMPORTS = [
  { href: '/imports/locations', label: 'Bulk import locations', description: 'Add new locations from Excel' },
  {
    href: '/imports/locations-update',
    label: 'Bulk update locations',
    description: 'Change existing locations by code',
  },
] as const;

const LOCATION_MASTERS = [
  { href: '/settings/data-setup/location-group', label: 'Location groups', description: undefined },
  {
    href: '/settings/data-setup/location-zone',
    label: 'Location zones',
    description: 'Zones, pick priority and SKU spread',
  },
  {
    href: '/settings/data-setup/mobile-cart-type',
    label: 'Mobile cart types',
    description: 'Levels, columns, dimensions, operation',
  },
] as const;

/**
 * Whether the header leaves New location out because the empty grid shows it (F-30). True only for
 * a settled, unfiltered list with no rows at all; any row, filter, load or error keeps it in the header.
 */
export function emptyStateCarriesNewLocation(g: {
  readonly bare: boolean;
  readonly rows: readonly unknown[];
  readonly isLoading: boolean;
}): boolean {
  return g.bare && g.rows.length === 0 && !g.isLoading;
}

const REPLENISH_INVALIDATE = [['grid', LOCATIONS_GRID_KEY]] as const;

export function LocationsPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const narrow = useNarrowViewport();
  const perms = usePagePerms('settings.locations', PERMS);
  const warehouses = useWarehouseOptions();
  const clients = useClientOptions();
  const groups = useLookups('location_group');
  const zonesLookup = useLookups('location_zone');
  const fields = React.useMemo(
    () =>
      toFilterFields(LOCATION_FIELDS, {
        warehouseId: warehouses.options,
        locationGroupId: groups.options,
        locationZoneId: zonesLookup.options,
        dedicatedClientId: clients,
      }),
    [warehouses.options, groups.options, zonesLookup.options, clients],
  );
  const g = useGrid<LocationRow>({ gridKey: LOCATIONS_GRID_KEY, path: '/api/locations', fields });
  const customColumns = useCustomFieldColumns<LocationRow>('location');
  const columns = React.useMemo(() => [...LOCATION_COLUMNS, ...customColumns], [customColumns]);

  const whFilter = g.grid.query.filters.find((f) => f.field === 'warehouseId');
  const zoneWarehouse =
    whFilter && whFilter.op === 'in' && whFilter.values.length === 1 ? whFilter.values[0] : undefined;
  const zones = useApiQuery<ZoneCardData[]>(
    ['location-zones', zoneWarehouse ?? 'all'],
    '/api/locations/zones',
    { query: { warehouseId: zoneWarehouse } },
  );
  const zoneFilter = g.grid.query.filters.find((f) => f.field === 'locationZoneId');
  const activeZoneId = zoneFilter
    ? zoneFilter.op === 'in' && zoneFilter.values.length === 1
      ? zoneFilter.values[0]
      : zoneFilter.op === 'empty'
        ? null
        : undefined
    : undefined;

  const [wizard, setWizard] = React.useState<{
    open: boolean;
    editId: string | null;
    duplicateId?: string | null;
  }>({ open: false, editId: null });
  const [generator, setGenerator] = React.useState(false);
  const [log, setLog] = React.useState<LocationRow | null>(null);
  const [toDelete, setToDelete] = React.useState<readonly LocationRow[] | null>(null);
  const [labels, setLabels] = React.useState<readonly unknown[] | null>(null);
  const action = useAction([['grid', LOCATIONS_GRID_KEY], ['location-zones']]);
  const replenish = useReplenishNow(REPLENISH_INVALIDATE);

  const refresh = () => {
    g.refetch();
    void zones.refetch();
  };
  const selectedRows = (ids: readonly string[]) => g.rows.filter((r) => ids.includes(r.id));

  // Which bulk / row action is in flight: its button shows a spinner and is disabled at once.
  const [busy, setBusy] = React.useState<'label' | 'lock' | 'unlock' | null>(null);
  const printLabels = async (ids: readonly string[]) => {
    setBusy('label');
    // Row-menu clicks close the menu, so the grid shell shows a "Preparing labels…" status meanwhile
    // (neutral tone, not the brand-red "info" toast — critic R2).
    const records = await action
      .run<unknown[]>('/api/locations/labels', 'POST', { ids })
      .finally(() => setBusy(null));
    if (records) setLabels(records);
  };
  const setLock = async (ids: readonly string[], locked: boolean) => {
    setBusy(locked ? 'lock' : 'unlock');
    const result = await action
      .run<BulkResponse>('/api/locations/bulk-lock', 'POST', { ids, locked })
      .finally(() => setBusy(null));
    if (result) {
      toastBulk(result, 'location', locked ? 'locked' : 'unlocked');
      g.clearSelection();
    }
  };
  const busyReason = busy ? 'Working on the last action…' : null;

  // Prefetch the detail route when a row is hovered or focused, so "Show details" responds at once.
  const prefetched = React.useRef(new Set<string>());
  const prefetchRow = (e: React.SyntheticEvent) => {
    const tr = (e.target as HTMLElement).closest?.('tr[data-index]');
    const row = tr ? g.rows[Number(tr.getAttribute('data-index'))] : undefined;
    if (!row || prefetched.current.has(row.id)) return;
    prefetched.current.add(row.id);
    router.prefetch(`/locations/${row.id}`);
    prefetchChangeLog(qc, `/api/locations/${row.id}/change-log`);
  };

  const lockReason = (ids: readonly string[], locked: boolean) => {
    const rows = selectedRows(ids);
    if (rows.length > 0 && rows.every((r) => r.isLocked === locked))
      return locked ? 'The selected locations are already locked' : 'The selected locations are not locked';
    return null;
  };
  const replenishReason = (ids: readonly string[]) => {
    const rows = selectedRows(ids);
    if (new Set(rows.map((r) => r.warehouseId)).size > 1)
      return 'The selected locations are in different warehouses. Replenish one warehouse at a time.';
    return null;
  };
  const deleteReason = (ids: readonly string[]) => {
    const rows = selectedRows(ids);
    const busy = rows.filter((r) => r.storedUnits > 0 || r.openTaskCount > 0);
    if (rows.length > 0 && busy.length === rows.length)
      return `Locations with inventory or open tasks can't be deleted (${busy
        .slice(0, 3)
        .map((r) => r.code)
        .join(', ')}${busy.length > 3 ? '…' : ''})`;
    return null;
  };

  const bulkActions: readonly BulkAction[] = [
    {
      key: 'label',
      label: busy === 'label' ? 'Preparing labels…' : 'Label',
      icon: busy === 'label' ? SpinningIcon : Printer,
      onSelect: (ids) => void printLabels(ids),
      disabledReason: perms.label ? busyReason : NO_PERMISSION,
    },
    {
      key: 'replenish',
      label: replenish.pending ? 'Replenishing…' : 'Replenish now',
      icon: replenish.pending ? SpinningIcon : RefreshCw,
      onSelect: (ids) =>
        void replenish.run(ids).then((r) => {
          if (r) g.clearSelection();
        }),
      eligibility: replenishReason,
      disabledReason: replenish.disabledReason,
    },
    {
      key: 'lock',
      label: busy === 'lock' ? 'Locking…' : 'Lock',
      icon: busy === 'lock' ? SpinningIcon : Lock,
      onSelect: (ids) => void setLock(ids, true),
      eligibility: (ids) => lockReason(ids, true),
      disabledReason: perms.edit ? busyReason : NO_PERMISSION,
    },
    {
      key: 'unlock',
      label: busy === 'unlock' ? 'Unlocking…' : 'Unlock',
      icon: busy === 'unlock' ? SpinningIcon : LockOpen,
      onSelect: (ids) => void setLock(ids, false),
      eligibility: (ids) => lockReason(ids, false),
      disabledReason: perms.edit ? busyReason : NO_PERMISSION,
    },
    {
      key: 'delete',
      label: 'Delete',
      icon: Trash2,
      onSelect: (ids) => setToDelete(selectedRows(ids)),
      eligibility: deleteReason,
      disabledReason: perms.delete ? null : NO_PERMISSION,
    },
  ];

  const rowActions = (row: LocationRow): readonly RowAction[] => [
    { key: 'details', label: 'Show details', icon: Eye, href: `/locations/${row.id}` },
    {
      key: 'edit',
      label: 'Edit',
      icon: Pencil,
      onSelect: () => setWizard({ open: true, editId: row.id }),
      disabledReason: perms.edit ? null : NO_PERMISSION,
    },
    {
      key: 'duplicate',
      label: 'Duplicate',
      icon: Copy,
      onSelect: () => setWizard({ open: true, editId: null, duplicateId: row.id }),
      disabledReason: perms.create ? null : NO_PERMISSION,
    },
    {
      key: 'label',
      label: 'Print label',
      icon: Printer,
      onSelect: () => void printLabels([row.id]),
      disabledReason: perms.label ? null : NO_PERMISSION,
    },
    {
      key: 'replenish',
      label: 'Replenish now',
      icon: RefreshCw,
      onSelect: () => void replenish.run([row.id]),
      disabledReason: replenish.disabledReason ?? replenishReason([row.id]),
    },
    row.isLocked
      ? {
          key: 'unlock',
          label: 'Unlock',
          icon: LockOpen,
          onSelect: () => void setLock([row.id], false),
          disabledReason: perms.edit ? null : NO_PERMISSION,
        }
      : {
          key: 'lock',
          label: 'Lock',
          icon: Lock,
          onSelect: () => void setLock([row.id], true),
          disabledReason: perms.edit ? null : NO_PERMISSION,
        },
    // One rule across M10: whoever can view the record can view its change log.
    { key: 'log', label: 'Change log', icon: History, onSelect: () => setLog(row) },
    {
      key: 'delete',
      label: 'Delete',
      icon: Trash2,
      destructive: true,
      onSelect: () => setToDelete([row]),
      disabledReason: !perms.delete
        ? NO_PERMISSION
        : row.storedUnits > 0
          ? `Holds ${row.storedUnits} units; move the stock first`
          : row.openTaskCount > 0
            ? `Has ${row.openTaskCount} open tasks`
            : null,
    },
  ];

  const assignCapacity = (
    <DropdownMenu>
      <DisabledReason reason={perms.assign_capacity ? null : NO_PERMISSION}>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" disabled={!perms.assign_capacity}>
            Assign capacity
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </DisabledReason>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Excel imports</DropdownMenuLabel>
        {CAPACITY_IMPORTS.map((i) => (
          <DropdownMenuItem key={i.href} href={i.href} icon={Upload}>
            {i.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const newLocation = perms.create ? (
    <Button variant="primary" onClick={() => setWizard({ open: true, editId: null, duplicateId: null })}>
      <Plus className="h-4 w-4" aria-hidden />
      New location
    </Button>
  ) : null;

  const emptyCarriesNew = emptyStateCarriesNewLocation(g);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Locations"
        helpHref="/locations/help#locations"
        actions={
          <MoreActions ariaLabel="More location actions">
            {perms.create ? (
              <DropdownMenuItem icon={Wand2} onSelect={() => setGenerator(true)}>
                Generate locations
              </DropdownMenuItem>
            ) : null}
            {perms.import_file
              ? LOCATION_IMPORTS.map((i) => (
                  <DropdownMenuItem key={i.href} href={i.href} icon={Upload} description={i.description}>
                    {i.label}
                  </DropdownMenuItem>
                ))
              : null}
            {/* Phones have no grid toolbar, so its capacity imports are here. */}
            {narrow && perms.assign_capacity
              ? CAPACITY_IMPORTS.map((i) => (
                  <DropdownMenuItem key={i.href} href={i.href} icon={Upload}>
                    {i.label}
                  </DropdownMenuItem>
                ))
              : null}
            {perms.create || perms.import_file || (narrow && perms.assign_capacity) ? (
              <DropdownMenuSeparator />
            ) : null}
            <DropdownMenuLabel>Location setup</DropdownMenuLabel>
            {LOCATION_MASTERS.map((i) => (
              <DropdownMenuItem key={i.href} href={i.href} icon={Settings2} description={i.description}>
                {i.label}
              </DropdownMenuItem>
            ))}
          </MoreActions>
        }
        // F-30: New location stays in the header on a list with rows. Only while the grid shows
        // its "No locations yet" state (which carries the same button) does the header leave it out.
        primary={emptyCarriesNew ? undefined : newLocation}
        pinPrimary
      />
      <ZoneSummaryStrip
        zones={zones.data?.data ?? []}
        loading={zones.isPending}
        activeZoneId={activeZoneId}
        onToggle={(zoneId) => {
          if (activeZoneId !== undefined && activeZoneId === zoneId) g.grid.removeFilter('locationZoneId');
          else
            g.grid.upsertFilter(
              zoneId === null
                ? { field: 'locationZoneId', op: 'empty' }
                : { field: 'locationZoneId', op: 'in', values: [zoneId] },
            );
        }}
      />
      <GridToolbar
        {...g.toolbarProps}
        onRefresh={refresh}
        searchPlaceholder="Search location code or barcode"
        bulkActions={narrow ? [] : bulkActions}
        bulkNoun="location"
        trailing={narrow ? undefined : assignCapacity}
      />
      <GridFetchShell
        fetching={g.isFetching && !g.isLoading}
        pending={g.isLoading}
        onRetry={() => void g.refetch()}
        status={
          busy === 'label'
            ? 'Preparing labels…'
            : busy === 'lock'
              ? 'Locking…'
              : busy === 'unlock'
                ? 'Unlocking…'
                : null
        }
      >
        <div
          className="hidden min-h-0 flex-1 flex-col sm:flex"
          onPointerOver={prefetchRow}
          onFocus={prefetchRow}
        >
          <DataGrid<LocationRow>
            {...g.gridProps}
            columns={columns}
            getRowId={(r) => r.id}
            rowActions={rowActions}
            emptyTitle="No locations yet"
            emptyDescription="Add one, generate a whole aisle, or import from Excel."
            emptyAction={newLocation}
          />
        </div>
        <LocationCardList
          rows={g.rows}
          total={g.gridProps.total}
          page={g.gridProps.page}
          pageSize={g.gridProps.pageSize}
          onPageChange={g.gridProps.onPageChange}
          loading={g.gridProps.loading}
          error={g.gridProps.error}
          onRetry={() => void g.refetch()}
          rowActions={rowActions}
          gridKey={g.gridProps.gridKey}
          queryString={g.gridProps.queryString}
          empty={
            g.filtered
              ? {
                  title: 'No locations match',
                  description: 'Change or clear the filters to see more.',
                  action: (
                    <Button variant="secondary" size="sm" onClick={g.gridProps.onClearFilters}>
                      Clear filters
                    </Button>
                  ),
                }
              : {
                  title: 'No locations yet',
                  description: 'Add one, generate a whole aisle, or import from Excel.',
                  action: newLocation,
                }
          }
        />
      </GridFetchShell>

      <LocationWizardDrawer
        open={wizard.open}
        editId={wizard.editId}
        duplicateId={wizard.duplicateId ?? null}
        defaultWarehouseId={zoneWarehouse ?? warehouses.defaultId}
        onOpenChange={(o) => setWizard((w) => ({ ...w, open: o }))}
        onSaved={(id) => {
          refresh();
          if (!wizard.editId) router.prefetch(`/locations/${id}`);
        }}
      />
      <LocationGeneratorDrawer
        open={generator}
        onOpenChange={setGenerator}
        defaultWarehouseId={zoneWarehouse ?? warehouses.defaultId}
        onCreated={(prefix) => {
          if (prefix) g.grid.setSearch(prefix, 'sw');
          else refresh();
        }}
      />
      <EntityChangeLogDrawer
        open={log !== null}
        onOpenChange={(o) => !o && setLog(null)}
        path={log ? `/api/locations/${log.id}/change-log` : null}
        title={`Change log · ${log?.code ?? ''}`}
      />
      <PrintOptionsModal
        open={labels !== null}
        onOpenChange={(o) => !o && setLabels(null)}
        typeKeys={['location-label']}
        records={labels ?? []}
        title="Print location labels"
      />
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => !o && setToDelete(null)}
        variant="danger"
        title={`Delete ${toDelete?.length === 1 ? `location ${toDelete[0]?.code}` : `${toDelete?.length ?? 0} locations`}?`}
        description="Capacities are removed with the location. Locations holding stock or with open tasks are skipped."
        confirmLabel="Yes, delete"
        cancelLabel="No"
        records={{
          columns: [
            { key: 'code', label: 'Location' },
            { key: 'warehouse', label: 'Warehouse' },
            { key: 'area', label: 'Area' },
            { key: 'status', label: 'Inventory' },
          ],
          rows: (toDelete ?? []).map((r) => ({
            code: r.code,
            warehouse: r.warehouseCode,
            area: r.areaType ?? 'None',
            status: <AvailabilityPill status={r.inventoryStatus} />,
          })),
        }}
        onConfirm={async () => {
          const ids = (toDelete ?? []).map((r) => r.id);
          const result = await action.run<BulkResponse>('/api/locations/bulk-delete', 'POST', { ids });
          if (result) {
            toastBulk(result, 'location', 'deleted');
            g.clearSelection();
          }
          setToDelete(null);
        }}
      />
    </div>
  );
}

/** Used by tests: whether a bulk delete selection is fully blocked. */
export function allBlocked(rows: readonly Pick<LocationRow, 'storedUnits' | 'openTaskCount'>[]): boolean {
  return rows.length > 0 && rows.every((r) => r.storedUnits > 0 || r.openTaskCount > 0);
}
