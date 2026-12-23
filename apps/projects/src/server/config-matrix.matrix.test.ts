/**
 * The configuration matrix for Projects (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher list, and every sibling
 * gate Projects owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * The standalone fallbacks (`SUBSCRIPTION_LIFECYCLE.md` section 4.2) run in every configuration that
 * has Projects, whatever the partner's state: the material list kept by hand without the WMS
 * (FB-01), hours logged by hand without Crew (FB-02) and the Projects report without Pulse (FB-06).
 * Those three checks live in `src/test/matrix-fallbacks.ts`, because the Projects job of a pull
 * request runs them too, on a cut of the release set (`standalone-fallbacks.db.test.ts`).
 *
 * Runs with `pnpm --filter kitstak-projects test:matrix` against DATABASE_URL.
 */
import * as vitest from 'vitest';
import { vi } from 'vitest';
import { switcherApps } from '@kitstak/ui/app-switcher';
import {
  LOCAL_URLS,
  callApi,
  describeMatrix,
  expectedApi,
  expectedCapability,
  expectedGate,
  expectedSwitcher,
  levelOf,
  ownerContext,
  ownerDomainContext,
  switcherList,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/server/session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getApiContext: vi.fn(async () => session.current),
}));

const { coreAccess } = await import('@kitstak/db/member-roles');
const { db } = await import('@/server/db');
const { apiRoute } = await import('@/server/http/api');
const { orgModuleFlags, orgProjectsAccess } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { integrationAvailability } = await import('@/server/integrations/detect');
const { pulseProfit } = await import('@/server/integrations/pulse-profit');
const { readCrewTimeOff } = await import('@/server/integrations/crew-time-off');
const { fallbackChecks, setupFallbacks } = await import('@/test/matrix-fallbacks');
type DomainContext = import('@/server/domain/_shared').DomainContext;

const ORIGIN = LOCAL_URLS.projects;
const handler = apiRoute(async () => ({ ok: true }), { permission: 'core.org.read' });
const domainContext = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;
const level = levelOf;

const checks: MatrixCheck[] = [
  {
    surface: 'gate',
    expected: (s) => expectedGate(s, 'projects'),
    actual: (org) => orgProjectsAccess(org.orgId),
  },
  {
    // What the (app) layout decides from the plan view: the lock screen, or the app full or view only.
    surface: 'page',
    expected: (s) => expectedGate(s, 'projects'),
    actual: async (org) => {
      const plan = await getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' });
      if (plan.access === 'locked') return plan.lock ? 'locked' : 'locked without a lock screen';
      return plan.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'projects', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET' }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'projects', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST' }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'projects'),
    actual: async (org) => {
      const [plan, modules] = await Promise.all([
        getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' }),
        orgModuleFlags(org.orgId),
      ]);
      const apps = switcherApps({
        current: 'projects',
        urls: LOCAL_URLS,
        entitled: { ...modules, projects: plan.access !== 'locked' },
        planBadges: plan.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'projects');
    },
  },
  {
    surface: 'cap:projects.crm.deals',
    expected: (s) => expectedCapability('projects.crm.deals', s, { use: 'read', answers: 'level' }),
    actual: async (org) => {
      const found = await integrationAvailability(domainContext(org), 'read');
      return level(found.crm, found.readOnly.crm);
    },
  },
  {
    surface: 'cap:projects.crm.deals#write',
    expected: (s) => expectedCapability('projects.crm.deals', s, { use: 'write', answers: 'level' }),
    actual: async (org) => {
      const found = await integrationAvailability(domainContext(org), 'write');
      return level(found.crm, found.readOnly.crm);
    },
  },
  {
    surface: 'cap:projects.inventory.availability',
    expected: (s) =>
      expectedCapability('projects.inventory.availability', s, { use: 'read', answers: 'level' }),
    actual: async (org) => {
      const found = await integrationAvailability(domainContext(org), 'read');
      return level(found.wms, found.readOnly.wms);
    },
  },
  {
    surface: 'cap:projects.inventory.availability#write',
    expected: (s) =>
      expectedCapability('projects.inventory.availability', s, { use: 'write', answers: 'level' }),
    actual: async (org) => {
      const found = await integrationAvailability(domainContext(org), 'write');
      return level(found.wms, found.readOnly.wms);
    },
  },
  {
    surface: 'cap:projects.pulse.profit',
    expected: (s) => expectedCapability('projects.pulse.profit', s, { use: 'read', answers: 'level' }),
    actual: async (org) => {
      const profit = await pulseProfit(domainContext(org), { id: org.orgId, name: 'Matrix project' });
      if (!profit.available) return profit.reason === 'not_licensed' ? 'off' : `off (${profit.reason})`;
      return profit.readOnly ? 'read_only' : 'full';
    },
  },
  {
    surface: 'cap:projects.crew.time_off',
    expected: (s) => expectedCapability('projects.crew.time_off', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => {
      const answer = await readCrewTimeOff(domainContext(org), {
        from: '2026-12-01',
        to: '2026-12-31',
        userIds: [org.userId],
      });
      return answer.available ? 'on' : 'off';
    },
  },
  // FB-01, FB-02 and FB-06. The pull request cut reads the same three checks
  // (`standalone-fallbacks.db.test.ts`).
  ...fallbackChecks,
];

await describeMatrix(vitest, {
  app: 'projects',
  warehouse: true,
  checks,
  setup: setupFallbacks,
  beforeEach: async (org) => {
    const owner = ownerContext(org);
    const { assignments: coreAssignments } = await coreAccess(db, org.orgId, org.userId, [owner.orgRole]);
    session.current = { ...owner, coreAssignments };
  },
});
