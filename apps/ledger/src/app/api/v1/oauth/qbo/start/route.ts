import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { toDomainContext } from '@/server/domain/_shared';
import { startConnect } from '@/server/domain/sync-connection';
import { isDomainError } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { getApiContext } from '@/server/session';

const OAUTH_COOKIE = 'ledger_qbo_oauth';

/**
 * "Connect QuickBooks" (docs/ledger/SPEC.md 8.2): sends the person to Intuit to sign in and pick the
 * company. The nonce of the signed state stays in an http only cookie for ten minutes, so only this
 * browser can finish. Needs `sync:manage`.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const back = new URL('/settings/accounting', request.url);
  const context = await getApiContext(request);
  if (!context)
    return NextResponse.redirect(
      new URL(`/login?next=${encodeURIComponent('/settings/accounting')}`, request.url),
    );
  try {
    // Connecting QuickBooks changes the workspace, so view only refuses it like any other write.
    await assertPlanAllows(context.org, { write: true });
    const started = await withOrg(context.org.id, () => startConnect(toDomainContext(context)));
    const response = NextResponse.redirect(started.url);
    response.cookies.set(OAUTH_COOKIE, started.nonce, {
      httpOnly: true,
      secure: new URL(request.url).protocol === 'https:',
      sameSite: 'lax',
      path: '/api/v1/oauth/qbo',
      maxAge: 600,
    });
    return response;
  } catch (error) {
    back.searchParams.set(
      'error',
      isDomainError(error) ? error.message : 'Ledger could not start connecting QuickBooks. Try again.',
    );
    return NextResponse.redirect(back);
  }
}
