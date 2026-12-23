/**
 * The configuration matrix for Ledger (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher, the Connected apps
 * list, and every sibling gate Ledger owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * Runs with `pnpm --filter kitstak-ledger test:matrix` against DATABASE_URL.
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
  NOT_APPLICABLE,
  ownerContext,
  ownerDomainContext,
  switcherList,
  type CapabilityProbeShape,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/server/session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getApiContext: vi.fn(async () => session.current),
}));

const { apiRoute } = await import('@/server/http/api');
const { orgLedgerAccess, orgModuleFlags } = await import('@/server/entitlements');
const { getPlanView } = await import('@/server/plan');
const { crmIsReady } = await import('@/server/domain/crm-accounts');
const { wmsBillSchema } = await import('@/server/domain/wms-bills');
const { wmsPurchaseSchema } = await import('@/server/domain/wms-purchase-orders');
const { pulseJobsAvailable, pulseMonthState, pulseRepeatMonths } = await import('@/server/domain/pulse-jobs');
const { projectsAvailable } = await import('@/server/domain/projects-tasks');
const { programsToBill } = await import('@/server/domain/program-invoices');
const { crewAvailability } = await import('@/server/domain/crew-hours');
const { trialBalance } = await import('@/server/domain/reports');
type DomainContext = import('@/server/domain/_shared').DomainContext;

const ORIGIN = LOCAL_URLS.ledger;
const handler = apiRoute(async () => ({ ok: true }), { permission: ['money:read'] });
const ctx = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;
const plan = (org: MatrixOrg) => getPlanView({ orgId: org.orgId, userId: org.userId, role: 'owner' });
const on = (value: unknown) => (value ? 'on' : 'off');

const WRITE: CapabilityProbeShape = { use: 'write', answers: 'boolean' };
const READ: CapabilityProbeShape = { use: 'read', answers: 'boolean' };

const cap = (
  id: string,
  probe: CapabilityProbeShape,
  actual: (org: MatrixOrg) => Promise<string>,
): MatrixCheck => ({
  surface: probe.use === 'write' ? `cap:${id}#write` : `cap:${id}`,
  expected: (s) => expectedCapability(id, s, probe),
  actual,
});

const both = (
  id: string,
  check: (context: DomainContext, use: 'read' | 'write') => Promise<unknown>,
): MatrixCheck[] => [
  cap(id, READ, async (org) => on(await check(ctx(org), 'read'))),
  cap(id, WRITE, async (org) => on(await check(ctx(org), 'write'))),
];

const checks: MatrixCheck[] = [
  {
    surface: 'gate',
    expected: (s) => expectedGate(s, 'ledger'),
    actual: (org) => orgLedgerAccess({ id: org.orgId }),
  },
  {
    surface: 'page',
    expected: (s) => expectedGate(s, 'ledger'),
    actual: async (org) => {
      const view = await plan(org);
      if (view.access === 'locked') return view.lock ? 'locked' : 'locked without a lock screen';
      return view.access;
    },
  },
  {
    surface: 'api.read',
    expected: (s) => expectedApi(s, 'ledger', 'read'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'GET' }),
  },
  {
    surface: 'api.write',
    expected: (s) => expectedApi(s, 'ledger', 'write'),
    actual: () => callApi(handler, { origin: ORIGIN, method: 'POST' }),
  },
  {
    surface: 'switcher',
    expected: (s) => expectedSwitcher(s, 'ledger'),
    actual: async (org) => {
      const [view, modules] = await Promise.all([plan(org), orgModuleFlags(org.orgId)]);
      const apps = switcherApps({
        current: 'ledger',
        urls: LOCAL_URLS,
        entitled: { ...modules, ledger: view.access !== 'locked' },
        planBadges: view.badges,
        notInPlan: [],
      });
      return switcherList(apps, 'ledger');
    },
  },
  // Display reads stay visible in view-only mode. Pickers and posting require full access.
  ...both('ledger.crm.accounts', crmIsReady),
  ...both('ledger.wms.bills', wmsBillSchema),
  ...both('ledger.wms.purchase_orders', wmsPurchaseSchema),
  ...both('ledger.pulse.billing', pulseJobsAvailable),
  cap('ledger.pulse.repeating_costs', READ, async (org) =>
    on((await pulseRepeatMonths(ctx(org), '2026-11', '2026-11')) !== null),
  ),
  cap('ledger.pulse.close', WRITE, async (org) => on(await pulseMonthState(ctx(org), '2026-11'))),
  ...both('ledger.projects.tasks', projectsAvailable),
  cap('ledger.projects.programs', WRITE, async (org) => on((await programsToBill(ctx(org))).available)),
  ...both(
    'ledger.crew.agency_hours',
    async (context, use) => (await crewAvailability(context, use)).available,
  ),
  {
    // FB-06 (SUBSCRIPTION_LIFECYCLE.md section 4.2): Ledger's own reports need no Pulse. The trial
    // balance answers in every configuration that has Ledger, whatever Pulse's state.
    surface: 'fallback:FB-06 own report',
    expected: (s) => (expectedGate(s, 'ledger') === 'locked' ? NOT_APPLICABLE : 'trial balance'),
    actual: async (org) => {
      const report = await trialBalance(ctx(org), '2026-11-30');
      return Array.isArray(report.rows) ? 'trial balance' : 'no rows';
    },
  },
];

await describeMatrix(vitest, {
  app: 'ledger',
  warehouse: true,
  checks,
  beforeEach: (org) => {
    session.current = ownerContext(org);
  },
});
