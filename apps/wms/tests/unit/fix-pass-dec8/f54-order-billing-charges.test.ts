// @vitest-environment jsdom
/**
 * F-54: "Download billing charges" on a shipment order must always answer: a CSV file plus a
 * toast when the order has charges, a clear "No charges yet" message when no bill has charged it,
 * and an error toast when the request fails. The file link is attached to the page while it is
 * clicked (a detached link is ignored by some browsers, which looked like "nothing happens").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
const toastCalls: { variant: string; title: string; message?: string }[] = [];
vi.mock('@/components/ui/toast', () => ({
  toast: {
    info: (title: string, message?: string) => toastCalls.push({ variant: 'info', title, message }),
    success: (title: string, message?: string) => toastCalls.push({ variant: 'success', title, message }),
    error: (title: string, message?: string) => toastCalls.push({ variant: 'error', title, message }),
  },
}));
vi.mock('@/components/orders/orders-client', () => ({
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong'),
}));

const { chargesCsv, downloadOrderCharges } =
  await import('@/components/orders/detail/billing-charges-download');

const order = { id: 'ord-1', code: 'SO000006' };
let clicked: { download: string; href: string; attached: boolean }[] = [];

beforeEach(() => {
  toastCalls.length = 0;
  clicked = [];
  apiFetch.mockReset();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ download: this.download, href: this.href, attached: document.body.contains(this) });
  });
  URL.createObjectURL = vi.fn(() => 'blob:charges');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('F-54: Download billing charges', () => {
  it('says there are no charges yet when no bill has charged the order', async () => {
    apiFetch.mockResolvedValue([]);
    expect(await downloadOrderCharges(order)).toBe('empty');
    expect(apiFetch).toHaveBeenCalledWith('/api/orders/ord-1/billing-charges');
    expect(toastCalls).toEqual([
      {
        variant: 'info',
        title: 'No charges yet',
        message: 'Charges are created when the bill is calculated.',
      },
    ]);
    expect(clicked).toEqual([]);
  });

  it('downloads a CSV of the charges and confirms it', async () => {
    apiFetch.mockResolvedValue([
      {
        reportCode: 'BILL-0001',
        feeName: 'Pick fee, first unit',
        operationType: 'Shipment',
        sku: 'GLW-1001',
        quantity: 1,
        unitPrice: 0.5,
        totalPrice: 0.5,
        activityDate: '2026-12-01',
      },
    ]);
    expect(await downloadOrderCharges(order)).toBe('downloaded');
    expect(clicked).toEqual([
      { download: 'SO000006-billing-charges.csv', href: 'blob:charges', attached: true },
    ]);
    expect(toastCalls.at(-1)).toMatchObject({ variant: 'success', title: 'Billing charges downloaded' });
  });

  it('shows an error when the request fails', async () => {
    apiFetch.mockRejectedValue(new Error('Server unavailable'));
    expect(await downloadOrderCharges(order)).toBe('failed');
    expect(toastCalls).toEqual([
      { variant: 'error', title: "Couldn't download billing charges", message: 'Server unavailable' },
    ]);
  });

  it('quotes CSV cells that hold commas or quotes', () => {
    const csv = chargesCsv([
      {
        reportCode: 'B1',
        feeName: 'Pick, "first"',
        operationType: 'Shipment',
        sku: null,
        quantity: 2,
        unitPrice: 1,
        totalPrice: 2,
        activityDate: null,
      },
    ]);
    expect(csv.split('\r\n')[1]).toBe('B1,"Pick, ""first""",Shipment,,2,1.00,2.00,');
  });
});
