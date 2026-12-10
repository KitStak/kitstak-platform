import { NextResponse } from 'next/server';
import { openPublicInvoice } from '@/server/domain/public-links';
import { documentFileName } from '@/server/domain/invoice-document';
import { fileResponse } from '@/server/http/api';
import { allowRequest, clientAddress, PUBLIC_LIMIT } from '@/server/http/rate-limit';
import { renderInvoicePdf } from '@/server/pdf/invoice';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const PUBLIC_HEADERS = { 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };

/** `GET /api/v1/public/invoices/[token]/pdf`: the PDF of the one invoice a link names. No login. Rate limited. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  if (!allowRequest(`public:${clientAddress(request.headers)}`, PUBLIC_LIMIT.max, PUBLIC_LIMIT.windowMs)) {
    return new NextResponse('Too many tries. Wait a few minutes and open the link again.', {
      status: 429,
      headers: { ...PUBLIC_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const { token } = await params;
  try {
    const found = await openPublicInvoice(token, 'pdf');
    if (!found)
      return new NextResponse('This link does not open an invoice. It may have expired.', {
        status: 404,
        headers: { ...PUBLIC_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    return fileResponse(
      {
        fileName: documentFileName(found.doc),
        contentType: 'application/pdf',
        body: await renderInvoicePdf(found.doc),
        inline: true,
      },
      PUBLIC_HEADERS,
    );
  } catch (error) {
    console.error(
      '[ledger] public invoice pdf failed',
      error instanceof Error ? error.message : String(error),
    );
    return new NextResponse('Something went wrong on our side. Please try again.', {
      status: 500,
      headers: { ...PUBLIC_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}
