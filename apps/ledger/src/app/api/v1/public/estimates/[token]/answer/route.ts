import { NextResponse } from 'next/server';
import { z } from 'zod';
import { decidePublicEstimate } from '@/server/domain/estimate-links';
import { isDomainError } from '@/server/errors';
import { allowRequest, clientAddress, PUBLIC_LIMIT } from '@/server/http/rate-limit';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
};
const body = z.object({
  decision: z.enum(['accepted', 'declined']),
  name: z.string().max(200).default(''),
  note: z.string().max(2000).nullable().optional(),
});

/**
 * `POST /api/v1/public/estimates/[token]/answer`: the customer accepts or turns down the estimate
 * the link names. No login; the token is the key. Same origin only, rate limited.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  if (!allowRequest(`public:${clientAddress(request.headers)}`, PUBLIC_LIMIT.max, PUBLIC_LIMIT.windowMs)) {
    return NextResponse.json(
      { error: { message: 'Too many tries. Wait a few minutes and try again.' } },
      { status: 429, headers: HEADERS },
    );
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin)
    return NextResponse.json(
      { error: { message: 'This answer must come from the estimate page.' } },
      { status: 403, headers: HEADERS },
    );
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: { message: 'Pick accept or turn down.' } },
      { status: 400, headers: HEADERS },
    );
  const { token } = await params;
  try {
    const decision = await decidePublicEstimate(token, {
      decision: parsed.data.decision,
      name: parsed.data.name,
      note: parsed.data.note ?? null,
    });
    return NextResponse.json({ data: { decision } }, { headers: HEADERS });
  } catch (error) {
    if (isDomainError(error))
      return NextResponse.json(
        { error: { message: error.message, fields: error.fields } },
        { status: error.code === 'CONFLICT' ? 409 : 400, headers: HEADERS },
      );
    console.error(
      '[ledger] public estimate answer failed',
      error instanceof Error ? error.message : String(error),
    );
    return NextResponse.json(
      { error: { message: 'Something went wrong on our side. Please try again.' } },
      { status: 500, headers: HEADERS },
    );
  }
}
