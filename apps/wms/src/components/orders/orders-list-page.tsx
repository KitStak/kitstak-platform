'use client';

/**
 * Shipment Orders list (Order Backlog `/orders`, Shipped & Canceled `/orders/shipped`):
 * shared grid (Equal / Starts With search, 67 typed filters, chips, saved views, column
 * chooser, density, page sizes, async Excel export) + the Logiwa bulk menus.
 */
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  ChevronDown,
  Edit3,
  Eye,
  FileSpreadsheet,
  History,
  MoreHorizontal,
  PackagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { DisabledReason } from '@/components/ui/tooltip';
import {
  DataGrid,
  GridToolbar,
  useGrid,
  useRowNav,
  type FilterFieldDef,
  type RowAction,
} from '@/components/grid';
import { carrierLabel } from '@/lib/carrier-label';
import { useFormat } from '@/lib/format';
import { OrderStatusPill } from './order-status-pill';
import { ChangeLogDrawer } from '@/components/shared';
import { PageHeader } from '@/components/layout/page-header';
import { usePermissionSet } from '@/lib/permissions-client';
import {
  filterFieldsForView,
  ORDER_PERMISSIONS,
  SHIPMENT_ORDERS_GRID_KEY,
  SHIPPED_ORDERS_GRID_KEY,
  type OrderFilterField,
  type OrderView,
} from '@/lib/grid-defs/orders/shipment-orders';
import { exportColumnsForView } from './orders-export-columns';
import { buildOrderColumns } from './orders-columns';
import {
  bulkToast,
  errorMessage,
  runBulk,
  useInvalidateOrders,
  useOrderOptions,
  type OrderFormOptions,
  type OrderRow,
} from './orders-client';
import { eligibility } from './bulk/order-eligibility';
import { CHECKING_PERMISSIONS } from './use-order-permissions';
import { OrderBulkMenus } from './bulk/order-bulk-menus';

const COPY: Readonly<Record<OrderView, { readonly title: string; readonly gridKey: string }>> = {
  backlog: {
    title: 'Shipment orders',
    gridKey: SHIPMENT_ORDERS_GRID_KEY,
  },
  shipped: {
    title: 'Shipped and canceled orders',
    gridKey: SHIPPED_ORDERS_GRID_KEY,
  },
};

/** Builds client filter defs: dynamic enums get their options from the option lists. */
export function resolveFilterFields(
  fields: readonly OrderFilterField[],
  options: OrderFormOptions | undefined,
): readonly FilterFieldDef[] {
  return fields.map((f): FilterFieldDef => {
    let dyn: readonly { value: string; label: string }[] | undefined;
    if (f.dynamic === 'client') dyn = options?.clients;
    else if (f.dynamic === 'warehouse') dyn = options?.warehouses;
    else if (f.dynamic === 'tag') dyn = options?.tags;
    else if (f.dynamic === 'retailer') dyn = options?.retailers;
    else if (f.dynamic === 'carrier')
      dyn = options?.carrierCodes.map((o) => ({ value: o.value, label: carrierLabel(o.label) }));
    else if (f.dynamic === 'orderType')
      dyn = options?.orderTypes.map((o) => ({ value: o.label, label: o.label }));
    return {
      field: f.field,
      label: f.label,
      type: f.type,
      ...(f.dynamic
        ? { options: (dyn ?? []).map((o) => ({ value: o.value, label: o.label })) }
        : f.options
          ? { options: f.options }
          : {}),
      ...(f.decimals !== undefined ? { decimals: f.decimals } : {}),
      ...(f.allowEmpty ? { allowEmpty: true } : {}),
      ...(f.group ? { group: f.group } : {}),
      ...(f.description ? { description: f.description } : {}),
    };
  });
}

function ImportMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary">
          <Upload className="h-3.5 w-3.5" aria-hidden />
          Import
          <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[260px]">
        <DropdownMenuItem
          icon={FileSpreadsheet}
          href="/imports/shipment-orders"
          description="Create orders from an Excel file"
        >
          Bulk import shipment orders
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={FileSpreadsheet}
          href="/imports/shipment-orders-update"
          description="Update existing orders by order code"
        >
          Bulk update shipment orders
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={ScanLine}
          href="/imports/so-serials"
          description="Attach serial numbers to order lines"
        >
          Import serial numbers
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Header controls while /api/me loads: present and disabled, so the header never jumps. */
function PendingHeaderActions() {
  return (
    <DisabledReason reason={CHECKING_PERMISSIONS}>
      <Button variant="secondary" disabled className="max-md:hidden">
        <Upload className="h-3.5 w-3.5" aria-hidden />
        Import
        <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
      </Button>
    </DisabledReason>
  );
}

function HeaderActions({
  view,
  ready,
  canImport,
  onRefresh,
}: {
  readonly view: OrderView;
  readonly ready: boolean;
  readonly canImport: boolean;
  readonly onRefresh: () => void;
}) {
  const showImport = view === 'backlog' && canImport;
  return (
    <>
      {!ready && view === 'backlog' ? <PendingHeaderActions /> : null}
      {ready && showImport ? (
        <span className="hidden md:contents">
          <ImportMenu />
        </span>
      ) : null}
      {/* Phones: imports and Refresh live in an overflow menu. */}
      <span className="flex items-center gap-2 md:hidden" data-testid="orders-mobile-actions">
        <MobileOverflowMenu canImport={ready && showImport} onRefresh={onRefresh} />
      </span>
    </>
  );
}

/** The one crimson action of the open orders list (header, and the empty state while the list is empty). */
function NewOrderButton({ ready, allowed }: { readonly ready: boolean; readonly allowed: boolean }) {
  if (!ready)
    return (
      <DisabledReason reason={CHECKING_PERMISSIONS}>
        <Button variant="primary" disabled>
          <Plus className="h-3.5 w-3.5" aria-hidden />
          New shipment order
        </Button>
      </DisabledReason>
    );
  if (!allowed) return null;
  return (
    <Link href="/orders/new" className={buttonVariants({ variant: 'primary' })}>
      <Plus className="h-3.5 w-3.5" aria-hidden />
      New shipment order
    </Link>
  );
}

function MobileOverflowMenu({
  canImport,
  onRefresh,
}: {
  readonly canImport: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="icon" aria-label="More order actions">
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px]">
        <DropdownMenuItem icon={RefreshCw} onSelect={onRefresh}>
          Refresh
        </DropdownMenuItem>
        {canImport ? (
          <>
            <DropdownMenuItem
              icon={FileSpreadsheet}
              href="/imports/shipment-orders"
              description="Create orders from an Excel file"
            >
              Bulk import shipment orders
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={FileSpreadsheet}
              href="/imports/shipment-orders-update"
              description="Update existing orders by order code"
            >
              Bulk update shipment orders
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={ScanLine}
              href="/imports/so-serials"
              description="Attach serial numbers to order lines"
            >
              Import serial numbers
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shipped tab default: "Actual shipment date: last 7 days" when the URL carries no grid state. */
function useShippedDefault(view: OrderView, g: ReturnType<typeof useGrid<OrderRow>>): void {
  const params = useSearchParams();
  const applied = React.useRef(false);
  React.useEffect(() => {
    if (applied.current || view !== 'shipped' || g.views.isLoading) return;
    applied.current = true;
    const hasGridState = [...params.keys()].some((k) => k === 'q' || k === 'sort' || k.startsWith('f.'));
    if (!hasGridState && !g.views.views.some((v) => v.isDefault)) {
      g.grid.setQuery({
        filters: [{ field: 'shippedAt', op: 'date', date: { kind: 'fixed', preset: 'last7d' } }],
      });
    }
  }, [view, g.views.isLoading, g.views.views, g.grid, params]);
}

/** Phone card (below `md`): order #, client, status chip and a humanized order date. */
function OrderMobileCard({ row }: { readonly row: OrderRow }) {
  const fmt = useFormat();
  const orderDate = row.orderDate as string | null | undefined;
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold text-foreground">{row.code}</span>
        <OrderStatusPill status={row.status} size="sm" />
      </span>
      <span className="truncate text-xs text-body">{String(row.clientName ?? 'None')}</span>
      {/* "Nov 12, 3:54 AM" (format.ts humanDateTime); the full timestamp stays on the title. */}
      <span className="text-xs text-faint" title={orderDate ? fmt.dateTime(orderDate) : undefined}>
        {fmt.humanDateTime(orderDate)}
      </span>
    </span>
  );
}

export function OrdersListPage({ view }: { readonly view: OrderView }) {
  const rowNav = useRowNav();
  const copy = COPY[view];
  const { permissions, isLoading: permissionsLoading } = usePermissionSet();
  const options = useOrderOptions();
  const fields = React.useMemo(
    () => resolveFilterFields(filterFieldsForView(view), options.data?.data),
    [view, options.data],
  );
  const extraQuery = React.useMemo(() => ({ view }), [view]);
  const g = useGrid<OrderRow>({ gridKey: copy.gridKey, path: '/api/orders', fields, extraQuery });
  useShippedDefault(view, g);
  const columns = React.useMemo(() => buildOrderColumns(view), [view]);
  const [changeLog, setChangeLog] = React.useState<OrderRow | null>(null);
  const [deleteRow, setDeleteRow] = React.useState<OrderRow | null>(null);
  const [returnInfoOpen, setReturnInfoOpen] = React.useState(false);

  // Selection survives paging: remember every row seen so bulk menus know their facts.
  const seen = React.useRef(new Map<string, OrderRow>());
  for (const r of g.rows) seen.current.set(r.id, r);
  const selectedRows = g.selectedIds
    .map((id) => seen.current.get(id))
    .filter((r): r is OrderRow => Boolean(r));

  const invalidateOrders = useInvalidateOrders();
  // Refetch the grid now and invalidate counts/detail caches so status chips and pills update at once.
  const refresh = () => {
    g.clearSelection();
    g.refetch();
    void invalidateOrders();
  };

  const rowActions = (row: OrderRow): readonly RowAction[] => {
    const href = `/orders/${encodeURIComponent(row.code)}`;
    const deleteReason = permissionsLoading
      ? CHECKING_PERMISSIONS
      : !permissions.has(ORDER_PERMISSIONS.delete)
        ? "You don't have permission to delete orders"
        : row.status !== 'Open'
          ? `Only Open orders can be deleted; this order is ${row.status}.`
          : row.jobId
            ? 'This order is in a job. Remove it from the job first.'
            : null;
    return [
      { key: 'details', label: 'Show details', icon: Eye, href },
      {
        key: 'edit',
        label: 'Edit',
        icon: Edit3,
        href: `${href}?tab=edit&step=details`,
        disabledReason: permissionsLoading
          ? CHECKING_PERMISSIONS
          : permissions.has(ORDER_PERMISSIONS.edit)
            ? null
            : "You don't have permission to edit orders",
      },
      { key: 'log', label: 'Change log', icon: History, onSelect: () => setChangeLog(row) },
      {
        key: 'delete',
        label: 'Delete',
        icon: Trash2,
        destructive: true,
        disabledReason: deleteReason,
        onSelect: () => setDeleteRow(row),
      },
    ];
  };

  const returnInfoReason = eligibility.returnInfo(selectedRows);
  const canCreate = permissions.has(ORDER_PERMISSIONS.create);
  const newOrder =
    view === 'backlog' ? <NewOrderButton ready={!permissionsLoading} allowed={canCreate} /> : null;
  // While permissions load the bulk menus render disabled ("Checking permissions…") instead of being absent.
  const canMutate =
    permissionsLoading ||
    [...permissions].some((p) => p.startsWith('fulfillment.shipment_orders.') && !p.endsWith('.view'));

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-0 flex-col overflow-hidden pb-4">
      <PageHeader
        title={copy.title}
        tabs="orders"
        actions={
          <HeaderActions
            view={view}
            ready={!permissionsLoading}
            canImport={permissions.has(ORDER_PERMISSIONS.import)}
            onRefresh={refresh}
          />
        }
        primary={newOrder}
      />
      <GridToolbar
        {...g.toolbarProps}
        searchPlaceholder="Order code, store order #, customer, tracking"
        onRefresh={refresh}
        trailing={
          canMutate ? (
            // Drawn once rows are selected; it stays mounted so an open dialog survives the refresh.
            <span className={selectedRows.length === 0 ? 'hidden' : 'contents'}>
              {view === 'shipped' && permissions.has(ORDER_PERMISSIONS.edit) ? (
                <DisabledReason reason={returnInfoReason}>
                  <Button
                    variant="secondary"
                    className="max-md:hidden"
                    disabled={Boolean(returnInfoReason)}
                    title="Set the return carrier, shipping option, cost and tracking numbers for the selected orders"
                    onClick={() => setReturnInfoOpen(true)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    Bulk update return info
                  </Button>
                </DisabledReason>
              ) : null}
              <OrderBulkMenus
                view={view}
                rows={selectedRows}
                onChanged={refresh}
                returnInfoOpen={returnInfoOpen}
                onReturnInfoOpenChange={setReturnInfoOpen}
              />
            </span>
          ) : null
        }
      />
      <div className="flex min-h-0 flex-1 flex-col">
        <DataGrid<OrderRow>
          {...g.gridProps}
          queryString={`${g.gridProps.queryString}${g.gridProps.queryString ? '&' : ''}view=${view}`}
          exportColumns={exportColumnsForView(view)}
          columns={columns}
          getRowId={(row) => row.id}
          rowActions={rowActions}
          onRowClick={(row) => rowNav.navigate(row.id, `/orders/${encodeURIComponent(row.code)}`)}
          pendingRowId={rowNav.pendingRowId}
          renderMobileCard={(row) => <OrderMobileCard row={row} />}
          emptyTitle={view === 'shipped' ? 'No shipped or canceled orders yet' : 'No open orders'}
          emptyDescription={
            view === 'shipped'
              ? 'Orders move here when they ship or are canceled.'
              : 'Orders from your stores and orders you enter show up here.'
          }
          emptyAction={
            view === 'shipped' ? undefined : (
              <span className="flex flex-wrap items-center justify-center gap-2">
                {newOrder}
                <Link href="/products" className={buttonVariants({ variant: 'secondary' })}>
                  <PackagePlus className="h-3.5 w-3.5" aria-hidden />
                  Products
                </Link>
              </span>
            )
          }
        />
      </div>
      {changeLog ? (
        <ChangeLogDrawer
          open
          onOpenChange={(o) => (o ? undefined : setChangeLog(null))}
          entityType="shipment_order"
          entityId={changeLog.id}
          entityCode={changeLog.code}
        />
      ) : null}
      <ConfirmDialog
        open={deleteRow !== null}
        onOpenChange={(o) => (o ? undefined : setDeleteRow(null))}
        variant="danger"
        title="Are you sure you want to delete your order?"
        description="The order leaves every list; its change log keeps a Delete entry."
        records={
          deleteRow
            ? {
                columns: [
                  { key: 'code', label: 'Order code' },
                  { key: 'date', label: 'Order date' },
                  { key: 'status', label: 'Status' },
                ],
                rows: [
                  {
                    code: deleteRow.code,
                    date: new Date(String(deleteRow.orderDate)).toLocaleString(),
                    status: deleteRow.status,
                  },
                ],
              }
            : undefined
        }
        cancelLabel="No"
        confirmLabel="Yes"
        onConfirm={async () => {
          if (!deleteRow) return;
          try {
            const result = await runBulk('delete', { ids: [deleteRow.id] });
            bulkToast(result, 'deleted', new Map([[deleteRow.id, deleteRow.code]]));
            refresh();
          } catch (error) {
            toast.error('Delete failed', errorMessage(error));
          }
        }}
      />
      <span className="sr-only" aria-live="polite">
        {g.isFetching ? 'Loading orders' : `${g.total} orders`}
      </span>
    </div>
  );
}
