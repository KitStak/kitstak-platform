import { apiRoute } from '@/server/http/api';
import { getInvoiceDetail } from '@/server/domain/invoice-reads';
import { notFound } from '@/server/errors';

/** `GET /api/v1/invoices/[ref]`: one invoice by number or id, with its timeline, emails and entries. */
export const GET = apiRoute<{ ref: string }>(
  async ({ ctx, params }) => {
    const detail = await getInvoiceDetail(ctx, decodeURIComponent(params.ref));
    if (!detail) throw notFound('That invoice');
    const { doc, ...rest } = detail;
    // The logo bytes stay on the server; the PDF route carries them.
    return { ...rest, doc: { ...doc, shop: { ...doc.shop, logo: null } } };
  },
  { permission: ['money:read'] },
);
