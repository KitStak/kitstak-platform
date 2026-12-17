/**
 * The configuration matrix for Crew (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher, and every sibling
 * state Crew shows, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-crew test:matrix` against DATABASE_URL.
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
  ownerContext,
  switcherList,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/server/session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getApiContext: vi.fn(async () => session.current),
}));

const { apiRoute } = await import('@/server/http/api');
const { orgCrewAccess, orgSiblingFlags } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { ledgerState, resetSiblingCache, siblingStates } = await import('@/server/integrations/sibling');

const ORIGIN = LOCAL_URLS.crew;
const handler = apiRoute(async () => ({ ok: true }), { permission: 'crew:read' });
const plan = (org: MatrixOrg) => getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' });

/** `on` when connected, `off` when not on the plan, and the state itself otherwise. */
function shown(state: 'connected' | 'not_set_up' | 'not_on_plan'): string {
  if (state === 'connected') return 'on';
  return state === 'not_on_plan' ? 'off' : `off (${state})`;
}

const sibling = (id: string, app: 'pulse' | 'projects' | 'wms' | 'crm'): MatrixCheck[] => [
  {
    surface: `cap:${id}`,
    expected: (s) => expectedCapability(id, s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => shown((await siblingStates(org.orgId, 'read'))[app].state),
  },
  {
    surface: `cap:${id}#write`,
    expected: (s) => expectedCapability(id, s, { use: 'write', answers: 'boolean' }),
    // Match the default access used by syncNow and the link pickers.
    actual: async (org) => shown((await siblingStates(org.orgId))[app].state),
  },
];

const checks: MatrixCheck[] = [
  {
    surface: 'gate',
    expected: (s) => expectedGate(s, 'crew'),
    actual: (org) => orgCrewAccess({ id: org.orgId, slug: org.slug }),
  },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'crew'),
    actual: async (org) => {
      const view = await plan(org);
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'crew', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET' }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'crew', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST' }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'crew'),
    actual: async (org) => {
      const [view, modules] = await Promise.all([plan(org), orgSiblingFlags(org.orgId)]);
      const apps = switcherApps({
        current: 'crew',
        urls: LOCAL_URLS,
        entitled: { ...modules, crew: view.access !== 'locked' },
        planBadges: view.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'crew');
    },
  },
  ...sibling('crew.sites.from_wms', 'wms'),
  ...sibling('crew.jobs.from_pulse', 'pulse'),
  ...sibling('crew.builds.from_projects', 'projects'),
  ...sibling('crew.crm.won_deals', 'crm'),
  {
    surface: 'cap:crew.ledger.agency_check',
    expected: (s) => expectedCapability('crew.ledger.agency_check', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => shown((await ledgerState(org.orgId, 'read')).state),
  },
];

await describeMatrix(vitest, {
  app: 'crew',
  warehouse: true,
  checks,
  beforeEach: (org) => {
    session.current = ownerContext(org);
    resetSiblingCache();
  },
});
