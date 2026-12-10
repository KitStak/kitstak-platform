'use client';

/**
 * Client contracts + helpers for the Shipment Orders module: row/detail types (type-only
 * imports of the server shapes), option lists, bulk calls and their toasts.
 */
import * as React from 'react';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { apiFetch, isApiError } from '@/lib/api-client';
import { useApiQuery } from '@/lib/query-client';
import { toast } from '@/components/ui/toast';
import type { OrderDetail, OrderGridRow } from '@/server/repositories/orders';
import type { OrderFormOptions } from '@/server/repositories/orders-options';
import type { LabelBulkResult } from '@/server/repositories/orders-labels';
import type { PrintRecordsResult } from '@/server/repositories/orders-print';
import type { OrderBulkAction } from '@/lib/grid-defs/orders/shipment-orders';

export type OrderRow = OrderGridRow & {
  readonly customerName?: string;
  readonly shipState?: string;
  readonly storeName?: string | null;
  readonly jobCode?: string | null;
  readonly mergedOrderCode?: string | null;
};
export type { OrderDetail, OrderFormOptions, LabelBulkResult, PrintRecordsResult };

export const ORDERS_QUERY_KEY = ['grid'] as const;
export const orderDetailKey = (id: string) => ['order', id] as const;
/**
 * Every order mutation (save, hold/release, cancel, job, ship, duplicate, tag, label) refreshes
 * the grid, the detail, the counts and the audit views: the change-log drawer / activity
 * timeline (`["change-log", …]`) and the timeline ledger, so "Show change log" never shows a
 * pre-edit list (critic r5: the warmed drawer cache hid "Note is modified…" until reload).
 */
export const ORDER_INVALIDATE: readonly (readonly unknown[])[] = [
  ['grid'],
  ['order'],
  ['order-counts'],
  ['change-log'],
  ['timeline-ledger'],
];

export interface BulkOutcome {
  readonly succeeded: readonly string[];
  readonly failed: readonly { readonly id: string; readonly code: string; readonly message: string }[];
  readonly childIds?: readonly string[];
}

export function useOrderOptions(warehouseId?: string | null, clientId?: string | null) {
  return useApiQuery<OrderFormOptions>(
    ['order-options', warehouseId ?? '', clientId ?? ''],
    '/api/orders/options',
    {
      query: { warehouseId: warehouseId ?? undefined, clientId: clientId ?? undefined },
      staleTime: 60_000,
      // Keep the previous lists while a warehouse/client-scoped refetch runs (no "No results" flash).
      placeholderData: keepPreviousData,
    },
  );
}

/** Optimistically patches cached grid rows (e.g. status → On Hold) until the refetch lands. */
export function usePatchOrderRows(): (ids: readonly string[], patch: Partial<OrderRow>) => void {
  const qc = useQueryClient();
  return React.useCallback(
    (ids, patch) => {
      const set = new Set(ids);
      qc.setQueriesData<{ data?: unknown }>({ queryKey: ORDERS_QUERY_KEY }, (old) => {
        if (!old || !Array.isArray(old.data)) return old;
        return {
          ...old,
          data: (old.data as OrderRow[]).map((r) => (r && set.has(r.id) ? { ...r, ...patch } : r)),
        };
      });
    },
    [qc],
  );
}

export function useInvalidateOrders(): () => Promise<void> {
  const qc = useQueryClient();
  return React.useCallback(async () => {
    await Promise.all(ORDER_INVALIDATE.map((queryKey) => qc.invalidateQueries({ queryKey })));
  }, [qc]);
}

/** "3 of 4 orders cancelled · 1 failed" + the first failure reasons. */
export function bulkToast(result: BulkOutcome, verb: string, codes: ReadonlyMap<string, string>): void {
  const ok = result.succeeded.length;
  const all = ok + result.failed.length;
  const noun = all === 1 ? 'order' : 'orders';
  const base = `${ok} of ${all} ${noun} ${verb}`;
  if (result.failed.length === 0) {
    toast.success('Success', base);
    return;
  }
  const reasons = result.failed
    .slice(0, 3)
    .map((f) => `${codes.get(f.id) ?? 'Order'}: ${f.message}`)
    .join(' · ');
  const more = result.failed.length > 3 ? ` · +${result.failed.length - 3} more` : '';
  (ok > 0 ? toast.warning : toast.error)(
    ok > 0 ? `${base} · ${result.failed.length} failed` : 'Nothing changed',
    `${reasons}${more}`,
  );
}

export async function runBulk(action: OrderBulkAction, body: Record<string, unknown>): Promise<BulkOutcome> {
  return apiFetch<BulkOutcome>(`/api/orders/bulk/${action}`, { method: 'POST', body });
}

/** What the standalone Allocate action did (F-23). */
export interface AllocateOutcome {
  readonly allocated: readonly string[];
  readonly shortage: readonly string[];
  readonly failed: readonly { readonly id: string; readonly message: string }[];
}

/**
 * Allocates orders through the warehouse allocation algorithm without creating a picking job.
 * `/api/ops/allocate` works per warehouse, so the orders are sent one warehouse at a time.
 */
export async function allocateOrdersByWarehouse(
  orders: readonly { readonly id: string; readonly warehouseId: string }[],
): Promise<AllocateOutcome> {
  const byWarehouse = new Map<string, string[]>();
  for (const o of orders) byWarehouse.set(o.warehouseId, [...(byWarehouse.get(o.warehouseId) ?? []), o.id]);
  const allocated: string[] = [];
  const shortage: string[] = [];
  const failed: AllocateOutcome['failed'][number][] = [];
  for (const [warehouseId, orderIds] of byWarehouse) {
    const res = await apiFetch<AllocateOutcome>('/api/ops/allocate', {
      method: 'POST',
      body: { action: 'allocate', orderIds, warehouseId },
    });
    allocated.push(...res.allocated);
    shortage.push(...res.shortage);
    failed.push(...res.failed);
  }
  return { allocated, shortage, failed };
}

/** The toast after Allocate: allocated, short of stock (marked Shortage, reason on the order), failed. */
export function allocationSummary(
  o: AllocateOutcome,
  codes: ReadonlyMap<string, string>,
): { readonly tone: 'success' | 'warning' | 'error'; readonly title: string; readonly body: string } {
  const n = (k: number) => `${k} order${k === 1 ? '' : 's'}`;
  const parts = [`${n(o.allocated.length)} allocated and ready to pick.`];
  if (o.shortage.length)
    parts.push(`${n(o.shortage.length)} short of stock and marked Shortage. The reason is on each order.`);
  if (o.failed.length)
    parts.push(
      o.failed
        .slice(0, 3)
        .map((f) => `${codes.get(f.id) ?? 'Order'}: ${f.message}`)
        .join(' · ') + (o.failed.length > 3 ? ` · +${o.failed.length - 3} more` : ''),
    );
  const clean = o.shortage.length === 0 && o.failed.length === 0;
  const tone = clean ? 'success' : o.allocated.length ? 'warning' : 'error';
  const title = clean
    ? 'Orders allocated'
    : o.allocated.length
      ? 'Allocated with exceptions'
      : 'Nothing allocated';
  return { tone, title, body: parts.join(' ') };
}

/** Most orders one `/api/orders/bulk/labels` call takes (the server schema's cap). */
export const LABEL_BATCH_SIZE = 200;

/** Splits ids into runs of at most `size`, in order. */
export function inBatches<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Labels for any number of orders: "Select all 220 matching" sends them in batches of 200, one
 * after the other, and returns one merged result (one PDF tab, one result window) (F-13).
 */
export async function runLabels(
  action: 'create' | 'void' | 'reprint' | 'return' | 'void-return',
  ids: readonly string[],
): Promise<LabelBulkResult> {
  const batches = inBatches(ids, LABEL_BATCH_SIZE);
  if (batches.length <= 1)
    return apiFetch<LabelBulkResult>('/api/orders/bulk/labels', { method: 'POST', body: { action, ids } });
  const succeeded: string[] = [];
  const failed: LabelBulkResult['failed'][number][] = [];
  const outcomes: LabelBulkResult['outcomes'][number][] = [];
  const fileIds: string[] = [];
  for (const batch of batches) {
    const part = await apiFetch<LabelBulkResult>('/api/orders/bulk/labels', {
      method: 'POST',
      body: { action, ids: batch },
    });
    succeeded.push(...part.succeeded);
    failed.push(...part.failed);
    outcomes.push(...(part.outcomes ?? []));
    fileIds.push(...(part.fileIds ?? []));
  }
  return { succeeded, failed, outcomes, fileIds };
}

export async function fetchPrintRecords(type: string, ids: readonly string[]): Promise<PrintRecordsResult> {
  return apiFetch<PrintRecordsResult>('/api/orders/print-records', { method: 'POST', body: { type, ids } });
}

export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
  return isApiError(error) ? error.message : error instanceof Error ? error.message : fallback;
}

/** Opens stored label files: the first in a new tab (pop-up safe), the rest via toast. */
export function openFiles(fileIds: readonly string[]): void {
  if (fileIds.length === 0) return;
  const first = fileIds[0] as string;
  const url = fileUrl(first);
  // `noopener` in the features string makes window.open return null even when the tab opened,
  // which used to raise a false "Pop-up blocked". Open normally, then cut the opener link.
  const w = window.open(url, '_blank');
  if (w) {
    try {
      w.opener = null;
    } catch {
      /* cross-origin guard; nothing to detach */
    }
    return;
  }
  // Really blocked: offer an in-app link (a click is a user gesture, so it is never blocked).
  toast.show({
    id: `label-pdf-${first}`,
    variant: 'warning',
    title: 'Pop-up blocked',
    message:
      fileIds.length > 1
        ? `${fileIds.length} label files are ready. Open the first one here, or allow pop-ups for KitStak.`
        : 'The label PDF is ready. Open it here, or allow pop-ups for KitStak.',
    duration: 15000,
    action: { label: 'Open label PDF', onClick: () => void window.open(url, '_blank', 'noreferrer') },
  });
}

/** One stored file holding every label (`POST /api/files/merge-labels`). */
export async function mergeLabels(
  fileIds: readonly string[],
): Promise<{ readonly fileId: string; readonly count: number }> {
  return apiFetch('/api/files/merge-labels', { method: 'POST', body: { ids: fileIds } });
}

/**
 * Opens the tab synchronously (inside the click, so pop-up blockers allow it), runs `load`, then
 * points the tab at all its labels as one merged file. The tab closes again when no label came
 * back or the request failed (the error is re-thrown for the caller's toast). If the merge
 * itself fails, the tab shows the first label and a toast says why.
 */
export async function openLabelsWhenReady<T extends { readonly fileIds?: readonly string[] }>(
  load: () => Promise<T>,
): Promise<T> {
  const tab = typeof window === 'undefined' ? null : window.open('', '_blank');
  if (tab) {
    tab.opener = null;
    try {
      tab.document.title = 'Preparing labels…';
      tab.document.body.textContent = 'Preparing labels…';
    } catch {
      /* cross-origin blank page: nothing to write */
    }
  }
  let result: T;
  try {
    result = await load();
  } catch (error) {
    tab?.close();
    throw error;
  }
  const ids = result.fileIds ?? [];
  if (ids.length === 0) {
    tab?.close();
    return result;
  }
  let fileId = ids[0] as string;
  if (ids.length > 1) {
    try {
      fileId = (await mergeLabels(ids)).fileId;
    } catch (error) {
      toast.warning(
        "Couldn't put the labels in one file",
        `${errorMessage(error)} The first label is open; the rest are on each order.`,
      );
    }
  }
  if (tab) tab.location.href = fileUrl(fileId);
  else openFiles([fileId]);
  return result;
}

/** Inline URL of a stored file (label PDFs, printouts). */
export function fileUrl(fileId: string): string {
  return `/api/files/${encodeURIComponent(fileId)}?inline=1`;
}
