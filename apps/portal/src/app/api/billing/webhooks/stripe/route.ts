/**
 * Stripe webhook endpoint (docs/billing/CONTRACTS.md section 12.1). No session and no CORS: the
 * signature on the raw body is the only thing that is trusted. The body is never logged.
 */
import { processWebhook } from '@kitstak/billing/server';
import { legacyAllowed, legacyConsumer } from '../../consumer';
import { billingRuntime } from '@/server/billing/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function POST(request: Request): Promise<Response> {
  const denied = () =>
    Response.json({ ok: false, result: 'dedicated_worker_required' }, { status: 503, headers: NO_STORE });
  if (!legacyAllowed()) return denied();
  const rt = billingRuntime();
  if (rt.mode !== 'live' && rt.mode !== 'stripe_test') {
    return Response.json(
      { ok: false, message: 'Stripe is not set up on this server. Nothing was processed.' },
      { status: 503, headers: NO_STORE },
    );
  }
  // The signature covers the exact bytes Stripe sent, so read the raw text and never re-serialize.
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');
  // Authenticate before reserving the drain lock. The processor re-verifies the same bytes.
  try {
    if (!rt.gateway) return denied();
    rt.gateway.verifyWebhook(rawBody, signature);
  } catch {
    return Response.json({ ok: false, result: 'bad_signature' }, { status: 400, headers: NO_STORE });
  }
  return legacyConsumer(async () => {
    const outcome = await processWebhook(rt, { rawBody, signature });
    return Response.json(
      { ok: outcome.status === 200, result: outcome.result },
      { status: outcome.status, headers: NO_STORE },
    );
  }, denied);
}
