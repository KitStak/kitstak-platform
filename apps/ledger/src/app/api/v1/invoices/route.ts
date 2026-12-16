import { apiRoute } from '@/server/http/api';
import { INVOICE_TABS, listInvoices, type InvoiceTab } from '@/server/domain/invoice-reads';
import { isUuid } from '@/server/domain/_shared';

/** `GET /api/v1/invoices?tab=open&q=&customer=` (SPEC 9.9): the invoice list, money hidden by right. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => {
    const tab = (INVOICE_TABS as readonly string[]).includes(searchParams.get('tab') ?? '')
      ? (searchParams.get('tab') as InvoiceTab)
      : 'open';
    const customer = searchParams.get('customer');
    return listInvoices(ctx, {
      tab,
      q: searchParams.get('q'),
      customerId: customer && isUuid(customer) ? customer : null,
    });
  },
  { permission: ['money:read'] },
);
