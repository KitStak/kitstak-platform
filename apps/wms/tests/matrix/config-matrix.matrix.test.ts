/**
 * The configuration matrix for the WMS (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, and the route guard every API route and page runs (`requireWmsEntitlement`) for a
 * read and a write, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Not yet here: the app switcher (built inside `loadShellProps`, which needs the session and the
 * tenant handle) and the sibling cards (they read one client, bill or site through the tenant
 * handle). A later PR adds them; today every one of them asks `hasModule`, full access only.
 *
 * Runs with `pnpm --filter kitstak-wms test:matrix` against DATABASE_URL.
 */
import * as vitest from 'vitest';
import {
  describeMatrix,
  expectedApi,
  expectedGate,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const { getPlatformDb } = await import('@/server/api/db');
const { requireWmsEntitlement, wmsAccessForOrg } = await import('@/server/auth/entitlements');
const { getPlanView } = await import('@/server/auth/plan');
const { AppError } = await import('@/server/api/errors');

const CODES: Record<string, string> = { ENTITLEMENT_MISSING: '402 locked', PLAN_READ_ONLY: '402 read_only' };

/** What the route guard answers for this method on an ordinary API path. */
async function guard(org: MatrixOrg, method: 'GET' | 'POST'): Promise<string> {
  try {
    await requireWmsEntitlement(await getPlatformDb(), org.orgId, '/api/v1/inventory', method);
    return '200';
  } catch (error) {
    if (error instanceof AppError) return CODES[error.code] ?? `${error.status} ${error.code}`;
    throw error;
  }
}

const checks: MatrixCheck[] = [
  {
    surface: 'gate',
    expected: (s) => expectedGate(s, 'wms'),
    actual: async (org) => wmsAccessForOrg(await getPlatformDb(), org.orgId),
  },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'wms'),
    actual: async (org) => {
      const view = await getPlanView(await getPlatformDb(), {
        orgId: org.orgId,
        userId: org.userId,
        role: 'owner',
      });
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  { surface: 'api.read', expected: (s) => expectedApi(s, 'wms', 'read'), actual: (org) => guard(org, 'GET') },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'wms', 'write'),
    actual: (org) => guard(org, 'POST'),
  },
];

await describeMatrix(vitest, { app: 'wms', warehouse: true, checks });
