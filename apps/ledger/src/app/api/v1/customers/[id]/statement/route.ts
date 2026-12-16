import { apiFileRoute } from '@/server/http/api';
import { customerStatement, statementFileName } from '@/server/domain/statements';
import { renderStatementPdf } from '@/server/pdf/statement';

export const maxDuration = 30;

/** `GET /api/v1/customers/[id]/statement?asOf=` (SPEC 4.13): the customer statement PDF. `?download=1` saves it. */
export const GET = apiFileRoute<{ id: string }>(
  async ({ ctx, params, searchParams }) => {
    const doc = await customerStatement(ctx, decodeURIComponent(params.id), searchParams.get('asOf'));
    return {
      fileName: statementFileName(doc),
      contentType: 'application/pdf',
      body: await renderStatementPdf(doc),
      inline: searchParams.get('download') !== '1',
    };
  },
  { permission: ['money:read'] },
);
