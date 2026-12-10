import { NextResponse } from 'next/server';
import { openPublicInvoice } from '@/server/domain/public-links';
import { allowRequest, clientAddress, PUBLIC_LIMIT } from '@/server/http/rate-limit';

export const dynamic = 'force-dynamic';

const PUBLIC_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

/** `GET /api/v1/public/invoices/[token]` (SPEC 4.5.8, 9.9): the one invoice a link names. No login. Rate limited. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  if (!allowRequest(`public:${clientAddress(request.headers)}`, PUBLIC_LIMIT.max, PUBLIC_LIMIT.windowMs)) {
    return NextResponse.json(
      {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many tries. Wait a few minutes and open the link again.',
        },
      },
      { status: 429, headers: PUBLIC_HEADERS },
    );
  }
  const { token } = await params;
  try {
    const found = await openPublicInvoice(token, 'page');
    if (!found)
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'This link does not open an invoice. It may have expired.' } },
        { status: 404, headers: PUBLIC_HEADERS },
      );
    return NextResponse.json({ data: found.view }, { headers: PUBLIC_HEADERS });
  } catch (error) {
    console.error('[ledger] public invoice failed', error instanceof Error ? error.message : String(error));
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.' } },
      { status: 500, headers: PUBLIC_HEADERS },
    );
  }
}
