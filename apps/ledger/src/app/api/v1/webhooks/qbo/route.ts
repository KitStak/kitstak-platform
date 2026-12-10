import { NextResponse } from 'next/server';
import { recordWebhook } from '@/server/domain/sync-remote';
import { env } from '@/server/env';
import { verifyWebhook } from '@/server/sync/rules';

export const maxDuration = 30;
const MAX_BODY = 1_000_000;

/**
 * QuickBooks webhooks (docs/ledger/SPEC.md 8.5). Public, but every body must carry a valid
 * `intuit-signature` (HMAC SHA-256 with `QBO_WEBHOOK_VERIFIER`); anything else is refused with 401.
 * Notifications are only saved here; the tick reads them a minute later. Answers fast, as Intuit asks.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const verifier = env.QBO_WEBHOOK_VERIFIER;
  if (!verifier)
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: 'Webhooks are not set up on this server.' } },
      { status: 503 },
    );
  const body = await request.text();
  if (body.length > MAX_BODY)
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'Too large.' } }, { status: 413 });
  if (!verifyWebhook(body, request.headers.get('intuit-signature'), verifier))
    return NextResponse.json(
      { error: { code: 'UNAUTHENTICATED', message: 'The signature does not match.' } },
      { status: 401 },
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'Not JSON.' } }, { status: 400 });
  }
  const saved = await recordWebhook(parsed);
  return NextResponse.json({ data: { saved } }, { headers: { 'Cache-Control': 'no-store' } });
}
