import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { withOrg } from '@/server/db/scope';
import { toDomainContext } from '@/server/domain/_shared';
import { finishConnect } from '@/server/domain/sync-connection';
import { isDomainError } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { isSyncError } from '@/server/sync/errors';
import { getApiContext } from '@/server/session';

const OAUTH_COOKIE = 'ledger_qbo_oauth';

/**
 * Intuit sends the person back here with `code`, `realmId` and `state` (or `error` when they said
 * no). The state, the cookie nonce and the signed in person must all match before the code is traded
 * for tokens. Then back to Settings, Accounting tool with what happened.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const back = new URL('/settings/accounting', request.url);
  const jar = await cookies();
  const nonce = jar.get(OAUTH_COOKIE)?.value ?? null;
  const finish = (params: Record<string, string>) => {
    for (const [key, value] of Object.entries(params)) back.searchParams.set(key, value);
    const response = NextResponse.redirect(back);
    response.cookies.set(OAUTH_COOKIE, '', { path: '/api/v1/oauth/qbo', maxAge: 0 });
    return response;
  };
  if (url.searchParams.get('error'))
    return finish({
      error:
        url.searchParams.get('error') === 'access_denied'
          ? 'QuickBooks was not connected: the sign in was cancelled.'
          : 'QuickBooks did not finish the sign in. Try again.',
    });
  const context = await getApiContext(request);
  if (!context)
    return NextResponse.redirect(
      new URL(`/login?next=${encodeURIComponent('/settings/accounting')}`, request.url),
    );
  try {
    // Connecting QuickBooks changes the workspace, so view only refuses it like any other write.
    await assertPlanAllows(context.org, { write: true });
    const outcome = await withOrg(context.org.id, () =>
      finishConnect(toDomainContext(context), {
        code: url.searchParams.get('code') ?? '',
        realmId: url.searchParams.get('realmId') ?? '',
        state: url.searchParams.get('state') ?? '',
        nonce,
      }),
    );
    if (outcome.kind === 'different_company') return finish({ different: outcome.companyName });
    return finish({ connected: outcome.resumed ? 'resumed' : 'new' });
  } catch (error) {
    const message =
      isDomainError(error) || isSyncError(error)
        ? error.message
        : 'Ledger could not finish connecting QuickBooks. Try again.';
    if (!isDomainError(error) && !isSyncError(error)) console.error('[ledger] qbo callback failed', error);
    return finish({ error: message });
  }
}
