import { apiFileRoute } from '@/server/http/api';
import { estimateFileName, readEstimateDocument } from '@/server/domain/estimate-document';
import { renderInvoicePdf } from '@/server/pdf/invoice';

export const maxDuration = 30;

/** `GET /api/v1/estimates/[id]/pdf`: the estimate PDF from stored rows. `?download=1` saves it. */
export const GET = apiFileRoute<{ id: string }>(
  async ({ ctx, params, searchParams }) => {
    const doc = await readEstimateDocument(ctx, decodeURIComponent(params.id));
    return {
      fileName: estimateFileName(doc),
      contentType: 'application/pdf',
      body: await renderInvoicePdf(doc),
      inline: searchParams.get('download') !== '1',
    };
  },
  { permission: ['money:read'] },
);
