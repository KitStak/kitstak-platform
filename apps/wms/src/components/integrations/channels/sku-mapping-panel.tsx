'use client';

/**
 * SKU mapping tab of the Edit store connection drawer (F-64). Lists this store's listings (store
 * SKUs from Download Products) and the KitStak product each one maps to. Download Orders uses the
 * mapping before the exact SKU match, so a store SKU that differs from the KitStak SKU still
 * imports. Mapping saves at once through the Product listings link and unlink commands; it is not
 * part of the drawer's Save.
 */
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { apiFetch, apiRequest, isApiError } from '@/lib/api-client';
import { useApiQuery } from '@/lib/query-client';
import { useCan } from '@/lib/permissions-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import type { RunSummary } from '@/server/integrations/runtime/channel-runtime';
import type { ListingRow } from '@/server/repositories/listings';
import type { LinkSearchOption } from '@/server/repositories/products-options';

const PAGE_SIZE = 200;
type Show = 'unmapped' | 'all';

/** Same permission as the Run now command (`POST /api/integration-logs/methods/[id]/run`). */
const RUN_METHOD_PERMISSIONS = [
  'integrations.integrations.edit_setup',
  'integrations.integrations.create_setup',
] as const;

export function SkuMappingPanel({
  connectionId,
  clientId,
  downloadProductsMethodId,
}: {
  readonly connectionId: string;
  readonly clientId: string;
  /** The store's Download Products method; null hides the Download products button. */
  readonly downloadProductsMethodId: string | null;
}) {
  const qc = useQueryClient();
  const canMap = useCan('settings.product_listing.search_a_product').allowed;
  const canRun = useCan(RUN_METHOD_PERMISSIONS, 'any').allowed;
  const [show, setShow] = React.useState<Show>('unmapped');
  // Any listing on the store at all? None means Download Products has not run yet.
  const storeListings = useApiQuery<ListingRow[]>(
    ['channel-sku-mapping', connectionId, 'any'],
    '/api/listings',
    {
      query: { 'f.channelConnectionId': `in:${connectionId}`, ps: 1 },
    },
  );
  const noListings =
    !storeListings.isPending && !storeListings.isError && (storeListings.data?.meta?.total ?? 0) === 0;
  const key = ['channel-sku-mapping', connectionId, show];
  const listings = useApiQuery<ListingRow[]>(key, '/api/listings', {
    query: {
      'f.channelConnectionId': `in:${connectionId}`,
      ...(show === 'unmapped' ? { link: 'unlinked' } : {}),
      sort: 'sellerSku',
      ps: PAGE_SIZE,
    },
  });
  const rows = listings.data?.data ?? [];
  const total = listings.data?.meta?.total ?? rows.length;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['channel-sku-mapping', connectionId] });
  const [downloading, setDownloading] = React.useState(false);
  const downloadProducts = async () => {
    if (!downloadProductsMethodId) return;
    setDownloading(true);
    try {
      const { data: res } = await apiRequest<RunSummary>(
        `/api/integration-logs/methods/${downloadProductsMethodId}/run`,
        { method: 'POST', body: {} },
      );
      (res.status === 'Successful' || res.status === 'No Data'
        ? toast.success
        : res.status === 'Partially Successful'
          ? toast.warning
          : toast.error)(
        `Download Products · ${res.status}`,
        res.message ?? `${res.success} downloaded · ${res.error} failed`,
      );
      void storeListings.refetch();
      void listings.refetch();
    } catch (error) {
      toast.error("Couldn't download products", isApiError(error) ? error.message : 'Something went wrong');
    } finally {
      setDownloading(false);
    }
  };

  if (noListings)
    return (
      <EmptyState
        title="Download products first"
        description="This store has no SKUs in KitStak yet. Download its products, then map any store SKU that differs from the KitStak SKU."
        action={
          canRun && downloadProductsMethodId ? (
            <Button onClick={() => void downloadProducts()} disabled={downloading}>
              {downloading ? 'Downloading…' : 'Download products'}
            </Button>
          ) : undefined
        }
      />
    );

  return (
    <div className="flex flex-col gap-4">
      <Callout variant="info" title="Map store SKUs to KitStak products">
        When the store sells a product under a SKU that differs from the KitStak SKU, map it here. Download
        Orders uses the mapping first, then the exact SKU. Store SKUs appear after Download Products runs.
        Changes save right away.
      </Callout>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          size="sm"
          ariaLabel="Listings to show"
          value={show}
          onChange={(v) => setShow(v)}
          options={[
            { value: 'unmapped', label: 'Not mapped' },
            { value: 'all', label: 'All store SKUs' },
          ]}
        />
        <Link
          className="ml-auto text-xs text-primary hover:underline"
          href={`/products/listings?link=${show === 'unmapped' ? 'unlinked' : 'linked'}&f.channelConnectionId=in:${encodeURIComponent(connectionId)}`}
        >
          Open in Product listings
        </Link>
      </div>
      {listings.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : listings.isError ? (
        <EmptyState
          title="Couldn't load store SKUs"
          description={listings.error?.message}
          action={<Button onClick={() => void listings.refetch()}>Retry</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title={show === 'unmapped' ? 'Every store SKU is mapped' : 'No store SKUs yet'}
          description={
            show === 'unmapped'
              ? 'Each store SKU matches a KitStak product.'
              : 'Run Download Products to bring in this store’s SKUs.'
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-border">
          <table className="w-full text-xs">
            <thead className="bg-surface-sunken text-2xs text-secondary">
              <tr>
                <th className="px-3 py-2 text-left">Store SKU</th>
                <th className="px-3 py-2 text-left">Store title</th>
                <th className="w-72 px-3 py-2 text-left">KitStak product</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <MappingRow key={r.id} row={r} clientId={clientId} canMap={canMap} onChanged={refresh} />
              ))}
            </tbody>
          </table>
          {total > rows.length ? (
            <p className="border-t border-border px-3 py-2 text-2xs text-secondary">
              Showing {rows.length} of {total}. Open Product listings to see the rest.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function MappingRow({
  row,
  clientId,
  canMap,
  onChanged,
}: {
  readonly row: ListingRow;
  readonly clientId: string;
  readonly canMap: boolean;
  readonly onChanged: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const loadOptions = React.useCallback(
    async (q: string, signal: AbortSignal): Promise<readonly ComboboxOption[]> =>
      (
        await apiFetch<LinkSearchOption[]>('/api/products/link-search', {
          query: { clientId, q },
          signal,
        })
      ).map((p) => ({ value: p.id, label: p.sku, description: p.name })),
    [clientId],
  );
  const send = async (productId: string | null) => {
    setBusy(true);
    try {
      if (productId)
        await apiFetch(`/api/listings/${row.id}/link`, {
          method: 'POST',
          body: { productId, version: row.version },
        });
      else await apiFetch(`/api/listings/${row.id}/unlink`, { method: 'POST' });
      toast.success(productId ? 'SKU mapped' : 'Mapping removed', row.sellerSku);
      onChanged();
    } catch (error) {
      toast.error("Couldn't save the mapping", isApiError(error) ? error.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };
  return (
    <tr className="align-middle">
      <td className="px-3 py-2 font-mono">{row.sellerSku}</td>
      <td className="px-3 py-2 text-secondary">{row.name}</td>
      <td className="px-3 py-2">
        {canMap ? (
          <Combobox
            aria-label={`KitStak product for ${row.sellerSku}`}
            size="sm"
            loadOptions={loadOptions}
            minChars={1}
            selectedOptions={
              row.productId && row.productSku ? [{ value: row.productId, label: row.productSku }] : undefined
            }
            value={row.productId}
            onChange={(v) => {
              if (v !== row.productId) void send(v);
            }}
            placeholder="Search KitStak SKU or name"
            disabled={busy}
            clearable
          />
        ) : row.productSku ? (
          <span className="font-mono">{row.productSku}</span>
        ) : (
          <Badge tone="warning">Not mapped</Badge>
        )}
      </td>
    </tr>
  );
}
