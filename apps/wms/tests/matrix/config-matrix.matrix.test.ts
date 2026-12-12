/**
 * The configuration matrix for the WMS (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, and the route guard every API route and page runs (`requireWmsEntitlement`) for a
 * read and a write, compared with the oracle of `@kitstak/config-matrix`.
 *
 * The bill's Ledger gates (CR-4, F-127) run on the organization's own warehouse handle: the Ledger
 * line is a read (`cap:wms.billing.to_ledger`) and "Send to Ledger" a write
 * (`cap:wms.billing.to_ledger#write`).
 *
 * Not yet here: the app switcher (built inside `loadShellProps`, which needs the session and the
 * tenant handle) and the other sibling cards (they read one client or site through the tenant
 * handle). A later PR adds them.
 *
 * Runs with `pnpm --filter kitstak-wms test:matrix` against DATABASE_URL.
 */
import * as vitest from 'vitest';
import {
  describeMatrix,
  expectedApi,
  expectedCapability,
  expectedGate,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const { getPlatformDb, getTenantDbFor } = await import('@/server/api/db');
const { ledgerLineReach, ledgerSendReach } = await import('@/server/ledger/bridge');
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

/** The organization's own warehouse handle (tenancy: never the base `wms` schema handle). */
async function warehouse(org: MatrixOrg) {
  if (!org.warehouseSchema) throw new Error('The matrix organization has no warehouse.');
  return await getTenantDbFor(org.warehouseSchema);
}

const levelOf = (reach: { readonly level: string } | null): string => reach?.level ?? 'off';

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
  {
    // The bill's Ledger line: shown at full access, read only while Ledger is view only, off when locked.
    surface: 'cap:wms.billing.to_ledger',
    expected: (s) => expectedCapability('wms.billing.to_ledger', s, { use: 'read', answers: 'level' }),
    actual: async (org) => levelOf(await ledgerLineReach(await warehouse(org))),
  },
  {
    // "Send to Ledger" stays at the write use: a view only Ledger takes no bill (OR-103). A move to
    // `read` answers `read_only` while Ledger is view only and fails here.
    surface: 'cap:wms.billing.to_ledger#write',
    expected: (s) => expectedCapability('wms.billing.to_ledger', s, { use: 'write', answers: 'level' }),
    actual: async (org) => levelOf(await ledgerSendReach(await warehouse(org))),
  },
];

await describeMatrix(vitest, { app: 'wms', warehouse: true, checks });
