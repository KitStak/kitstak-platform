'use client';
/**
 * The WMS client chip under a won deal's name (fix list F-29): "WMS client BGGLOW", or "Won, no
 * WMS client yet · Add client", which opens a new WMS client filled in from the deal's account and
 * linked to it on save. Server: services/deal-wms-client.ts.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Warehouse } from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { dealWmsClientParts, type DealWmsClientDto } from '@/lib/deal-wms-client';
import { useOrgId } from '@/lib/hooks/org-context';

export function useDealWmsClient(itemId: string | null, enabled = true) {
  const orgId = useOrgId();
  return useQuery({
    queryKey: ['org', orgId, 'crm', 'wms-client', itemId ?? ''] as const,
    queryFn: ({ signal }) =>
      apiRequest<DealWmsClientDto>(`/crm/items/${itemId}/wms-client`, { orgId, signal }),
    enabled: enabled && Boolean(itemId),
    staleTime: 15_000,
    // The client is made in the WMS tab: coming back here shows it linked.
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

const CHIP =
  'inline-flex max-w-full items-center gap-2 rounded-full border border-border-subtle bg-panel px-2.5 py-1 text-xs font-medium text-fg-secondary hover:border-border-default hover:text-fg';

export function WmsClientLine({ data }: { readonly data: DealWmsClientDto }) {
  if (!data.show) return null;
  const [label, action] = dealWmsClientParts(data);
  const href = data.client?.url ?? data.newClientUrl;
  const dot = data.client ? 'var(--success)' : 'var(--warning)';
  const body = (
    <>
      <Warehouse aria-hidden className="size-3 shrink-0 text-primary" />
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: dot }} />
      <span className="truncate">
        {label}
        {action ? <span className="text-fg-link"> · {action}</span> : null}
      </span>
    </>
  );
  if (!href) {
    return (
      <span className={CHIP} data-testid="crm-wms-client-line">
        {body}
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={CHIP}
      data-testid="crm-wms-client-line"
      title={
        data.client
          ? `Open ${data.client.name} in KitStak WMS`
          : `Start the WMS client from ${data.accountName ?? 'the account'}`
      }
    >
      {body}
      <span className="sr-only"> (opens KitStak WMS in a new tab)</span>
    </a>
  );
}

export function ShipmentRequest({ itemId }: { itemId: string }) {
  const orgId = useOrgId();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  return (
    <>
      <button
        type="button"
        className={CHIP}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(false);
          try {
            const result = await apiRequest<{ url: string }>(`/crm/items/${itemId}/wms-client`, {
              orgId,
              method: 'POST',
              body: {},
            });
            window.location.assign(result.url);
          } catch {
            setError(true);
            setBusy(false);
          }
        }}
      >
        Open shipment order in WMS
      </button>
      {error && <span role="alert">Check access, the customer and any existing order request.</span>}
    </>
  );
}
