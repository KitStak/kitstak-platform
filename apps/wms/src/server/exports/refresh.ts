import { getPlatformDb } from '@/server/api/db';
import { buildAuthContext } from '@/server/auth/context';
import { getRequestSession } from '@/server/auth/session';
import { requireWmsEntitlement } from '@/server/auth/entitlements';
import type { NextRequest } from 'next/server';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
export function exportRefresh(db: AppDb, auth: AuthContext, request: NextRequest) {
  return async () => {
    const platform = await getPlatformDb();
    const session = await getRequestSession(platform, request);
    if (
      !session.ok ||
      session.user.orgId !== auth.user.orgId ||
      session.user.tenantSchema !== auth.user.tenantSchema ||
      session.user.id !== auth.user.id
    )
      return null;
    await requireWmsEntitlement(platform, session.user.orgId, request.nextUrl.pathname, request.method);
    return buildAuthContext(db, session.user, auth.context);
  };
}
