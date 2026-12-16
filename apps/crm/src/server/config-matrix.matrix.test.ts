/**
 * The configuration matrix for the CRM (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `withApi`, the app switcher, and the sibling gates
 * the CRM checks per workspace, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Not yet here: the cards that read one record (Projects tasks and deal won, Pulse profit, the
 * warehouse activity and client link). They need a seeded deal and account; a later PR adds them.
 *
 * Runs with `pnpm --filter kitstak-crm test:matrix` against DATABASE_URL.
 */
import * as vitest from 'vitest';
import { expect, vi } from 'vitest';
import { usesCoreRoles } from '@kitstak/db/member-roles';
import type { OrgMembership } from '@/server/auth/session';
import { switcherApps } from '@kitstak/ui/app-switcher';
import {
  LOCAL_URLS,
  callApi,
  describeMatrix,
  expectedApi,
  expectedCapability,
  expectedGate,
  expectedSwitcher,
  switcherList,
  type ApiCodes,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const sessionMock = vi.hoisted(() => ({
  getSessionFromHeaders: vi.fn(),
}));
vi.mock('@/server/auth/session', async (original) => ({
  ...(await original<typeof import('@/server/auth/session')>()),
  ...sessionMock,
}));
vi.mock('@/server/audit', () => ({ recordAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/server/services/admin-org', () => ({
  enforceNetworkPolicy: vi.fn().mockResolvedValue(undefined),
}));

const { withApi } = await import('@/server/api');
const { orgCrmAccess, orgModuleFlags } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { db } = await import('@/server/db');
const { ledgerOpen } = await import('@/server/services/ledger-bridge');
const { availability: programsAvailability } = await import('@/server/services/programs-bridge');
const { findOrgMembership } = await import('@/server/auth/session');
const { serviceContext } = await import('@/server/services/context');

const ORIGIN = LOCAL_URLS.crm;
const CRM_CODES: ApiCodes = { locked: 'entitlement.missing', readOnly: 'plan.read_only' };
const reader = withApi({ permission: 'board:read', rateLimit: false }, async () => ({ ok: true }));
const writer = withApi({ permission: 'board:write', rateLimit: false }, async () => ({ ok: true }));

// Use the same membership as the shell. withApi resolves it again on each request.
let owner: OrgMembership;
const plan = (org: MatrixOrg) =>
  getPlanView({ orgId: org.orgId, userId: org.userId, role: owner.roleString });
const service = (org: MatrixOrg) => serviceContext({ db, org: owner, user: { id: org.userId } });

const handler = (request: Request, route: { params: Promise<Record<string, never>> }) => {
  request.headers.set('x-org-id', owner.organization.id);
  return (request.method === 'POST' ? writer : reader)(request, route);
};

const checks: MatrixCheck[] = [
  { surface: 'gate', expected: (s) => expectedGate(s, 'crm'), actual: (org) => orgCrmAccess(org.orgId) },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'crm'),
    actual: async (org) => {
      const view = await plan(org);
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'crm', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET', codes: CRM_CODES }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'crm', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST', codes: CRM_CODES }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'crm'),
    actual: async (org) => {
      const [view, modules] = await Promise.all([plan(org), orgModuleFlags(org.orgId)]);
      const apps = switcherApps({
        current: 'crm',
        urls: LOCAL_URLS,
        entitled: { ...modules, crm: view.access !== 'locked' },
        planBadges: view.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'crm');
    },
  },
  {
    surface: 'cap:crm.projects.programs',
    expected: (s) => expectedCapability('crm.projects.programs', s, { use: 'read', answers: 'boolean' }),
    // The Programs tab reads with the read use (getItemPrograms, F-127).
    actual: async (org) =>
      (await programsAvailability(service(org), 'read')).reason === null ? 'on' : 'off',
  },
  {
    surface: 'cap:crm.ledger.balances',
    expected: (s) => expectedCapability('crm.ledger.balances', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => {
      // The Balance column values read with the read use (ledgerBalanceValues, F-127).
      const ledger = await ledgerOpen({ db, orgId: org.orgId }, 'read');
      return ledger.open ? 'on' : ledger.reason === 'locked' ? 'off' : `off (${ledger.reason})`;
    },
  },
];

await describeMatrix(vitest, {
  app: 'crm',
  checks,
  beforeEach: async (org) => {
    sessionMock.getSessionFromHeaders.mockResolvedValue({
      user: { id: org.userId, name: org.userName, email: org.userEmail },
      session: { id: `matrix-${org.orgId}` },
    });
    const membership = await findOrgMembership(org.userId, org.orgId);
    if (!membership) throw new Error('Missing CRM matrix owner');
    expect(membership.organization.id).toBe(org.orgId);
    expect(membership.role).toBe('owner');
    expect(membership.permissions).toEqual(expect.arrayContaining(['board:read', 'board:write']));
    if (usesCoreRoles('crm') || usesCoreRoles('core')) {
      for (const app of ['crm', 'core'] as const) {
        if (usesCoreRoles(app)) {
          expect(membership.assignments).toContainEqual(
            expect.objectContaining({ app, role: app + '.owner' }),
          );
        }
      }
    } else {
      expect(membership.assignments).toBeUndefined();
    }
    owner = membership;
  },
});
