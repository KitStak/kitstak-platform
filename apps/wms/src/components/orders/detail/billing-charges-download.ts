/**
 * Download billing charges on a shipment order (F-54): the billing report lines that charged the
 * order, as a CSV file. Every click ends in a file or a message: a file and a "downloaded" toast,
 * "No charges yet" when no bill has charged the order, or the error. Reads the order's charges
 * endpoint only, so it does not depend on how bills are calculated.
 */
import { apiFetch } from '@/lib/api-client';
import { toast } from '@/components/ui/toast';
import { errorMessage } from '../orders-client';

export interface OrderCharge {
  readonly feeName: string;
  readonly operationType: string;
  readonly sku: string | null;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly totalPrice: number;
  readonly activityDate: string | null;
  readonly reportCode: string;
}

export const NO_CHARGES_TITLE = 'No charges yet';
export const NO_CHARGES_MESSAGE = 'Charges are created when the bill is calculated.';

const HEAD = ['Bill number', 'Fee', 'Operation', 'SKU', 'Quantity', 'Unit price', 'Total', 'Activity date'];

const cell = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function chargesCsv(rows: readonly OrderCharge[]): string {
  const body = rows.map((r) => [
    r.reportCode,
    r.feeName,
    r.operationType,
    r.sku ?? '',
    r.quantity,
    Number(r.unitPrice).toFixed(2),
    Number(r.totalPrice).toFixed(2),
    r.activityDate ?? '',
  ]);
  return [HEAD, ...body].map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Saves text as a file. The link is attached to the page while it is clicked, which every browser honours. */
export function saveCsv(filename: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type ChargesDownloadResult = 'downloaded' | 'empty' | 'failed';

export async function downloadOrderCharges(order: {
  readonly id: string;
  readonly code: string;
}): Promise<ChargesDownloadResult> {
  let rows: readonly OrderCharge[];
  try {
    const data = await apiFetch<unknown>(`/api/orders/${encodeURIComponent(order.id)}/billing-charges`);
    rows = Array.isArray(data) ? (data as OrderCharge[]) : [];
  } catch (error) {
    toast.error("Couldn't download billing charges", errorMessage(error));
    return 'failed';
  }
  if (rows.length === 0) {
    toast.info(NO_CHARGES_TITLE, NO_CHARGES_MESSAGE);
    return 'empty';
  }
  try {
    saveCsv(`${order.code}-billing-charges.csv`, chargesCsv(rows));
  } catch (error) {
    toast.error("Couldn't download billing charges", errorMessage(error));
    return 'failed';
  }
  toast.success(
    'Billing charges downloaded',
    `${rows.length} ${rows.length === 1 ? 'charge' : 'charges'} for ${order.code}.`,
  );
  return 'downloaded';
}
