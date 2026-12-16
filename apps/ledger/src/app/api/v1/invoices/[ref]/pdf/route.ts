import { apiFileRoute } from '@/server/http/api';
import { invoiceDocumentForReader } from '@/server/domain/invoice-reads';
import { documentFileName } from '@/server/domain/invoice-document';
import { renderInvoicePdf } from '@/server/pdf/invoice';

export const maxDuration = 30;

/** `GET /api/v1/invoices/[ref]/pdf` (SPEC 4.5.8): the PDF from stored rows. `?download=1` saves it. */
export const GET = apiFileRoute<{ ref: string }>(
  async ({ ctx, params, searchParams }) => {
    const doc = await invoiceDocumentForReader(ctx, decodeURIComponent(params.ref));
    return {
      fileName: documentFileName(doc),
      contentType: 'application/pdf',
      body: await renderInvoicePdf(doc),
      inline: searchParams.get('download') !== '1',
    };
  },
  { permission: ['money:read'] },
);
