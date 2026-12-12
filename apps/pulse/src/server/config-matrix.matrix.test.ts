/**
 * The configuration matrix for Pulse (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher, the Programs menu
 * entry, and every sibling gate Pulse owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-pulse test:matrix` against DATABASE_URL.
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

const { apiRoute } = await import('@/server/http/api');
const { orgModuleFlags, orgPulseAccess } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { integrationAvailability } = await import('@/server/integrations/detect');
const { crewReady } = await import('@/server/integrations/crew');
const { ledgerReady } = await import('@/server/domain/sync-ledger');
const { getProgramsAvailability } = await import('@/server/domain/programs');
const { navFor } = await import('@/lib/nav');
type DomainContext = import('@/server/domain/_shared').DomainContext;

const ORIGIN = LOCAL_URLS.pulse;
const handler = apiRoute(async () => ({ ok: true }));
const ctx = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;
const plan = (org: MatrixOrg) => getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' });

/**
 * Programs readiness keeps its answer for 60 seconds per workspace, like the entitlement cache.
 * The matrix changes the plan of one workspace many times a second, so each configuration moves
 * the clock past that window (a real workspace sees a plan change in Programs within a minute).
 */
let clockOffset = 0;
const realNow = Date.now.bind(Date);

const sibling = (id: string, app: 'crm' | 'wms' | 'projects', use: 'read' | 'write'): MatrixCheck => ({
  surface: use === 'read' ? `cap:${id}` : `cap:${id}#write`,
  expected: (s) => expectedCapability(id, s, { use, answers: 'level' }),
  actual: async (org) => {
    const found = await integrationAvailability(ctx(org), use);
    return levelOf(found[app], found.readOnly[app]);
  },
});

const checks: MatrixCheck[] = [
  { surface: 'gate', expected: (s) => expectedGate(s, 'pulse'), actual: (org) => orgPulseAccess(org.orgId) },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'pulse'),
    actual: async (org) => {
      const view = await plan(org);
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'pulse', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET' }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'pulse', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST' }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'pulse'),
    actual: async (org) => {
      const [view, modules] = await Promise.all([plan(org), orgModuleFlags(org.orgId)]);
      const apps = switcherApps({
        current: 'pulse',
        urls: LOCAL_URLS,
        entitled: { ...modules, pulse: view.access !== 'locked' },
        planBadges: view.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'pulse');
    },
  },
  sibling('pulse.crm.deals', 'crm', 'read'),
  sibling('pulse.crm.deals', 'crm', 'write'),
  sibling('pulse.wms.jobs', 'wms', 'read'),
  sibling('pulse.wms.jobs', 'wms', 'write'),
  sibling('pulse.projects.time', 'projects', 'read'),
  sibling('pulse.projects.time', 'projects', 'write'),
  {
    // The Programs entry of the menu, as the shell builds it.
    surface: 'cap:pulse.programs',
    expected: (s) => expectedCapability('pulse.programs', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => {
      const programs = await getProgramsAvailability(ctx(org));
      const nav = navFor('owner', true, { programs: programs.available });
      return nav.some((entry) => entry.id === 'programs') ? 'on' : 'off';
    },
  },
  {
    surface: 'cap:pulse.labor.from_crew',
    expected: (s) =>
      expectedCapability('pulse.labor.from_crew', s, { use: 'closes_fallback', answers: 'boolean' }),
    actual: async (org) => ((await crewReady(ctx(org))) ? 'on' : 'off'),
  },
  {
    surface: 'cap:pulse.ledger.feed',
    expected: (s) => expectedCapability('pulse.ledger.feed', s, { use: 'read', answers: 'boolean' }),
    actual: async (org) => ((await ledgerReady(ctx(org))) ? 'on' : 'off'),
  },
];

await describeMatrix(vitest, {
  app: 'pulse',
  warehouse: true,
  checks,
  beforeEach: (org) => {
    session.current = ownerContext(org);
    clockOffset += 61_000;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset);
  },
});
