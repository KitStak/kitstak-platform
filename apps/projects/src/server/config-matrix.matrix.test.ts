/**
 * The configuration matrix for Projects (T-07, docs/architecture/CONFIGURATION_MATRIX.md), server
 * layer, with the plan gate on: for every configuration of the release set, the gate, the shell's
 * lock decision, an API read and write through `apiRoute`, the app switcher list, and every sibling
 * gate Projects owns, compared with the oracle of `@kitstak/config-matrix`.
 *
 * The standalone fallbacks (`SUBSCRIPTION_LIFECYCLE.md` section 4.2) run in every configuration that
 * has Projects, whatever the partner's state: the material list kept by hand without the WMS
 * (FB-01), hours logged by hand without Crew (FB-02) and the Projects report without Pulse (FB-06).
 *
 * Runs with `pnpm --filter kitstak-projects test:matrix` against DATABASE_URL.
 */
import * as vitest from 'vitest';
import { vi } from 'vitest';
import { sql } from 'drizzle-orm';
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
  NOT_APPLICABLE,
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
const { createProject } = await import('@/server/domain/projects');
const { createTask } = await import('@/server/domain/tasks');
const time = await import('@/server/domain/time');
const materials = await import('@/server/domain/materials');
const { getPortfolioReport } = await import('@/server/domain/portfolio');
type DomainContext = import('@/server/domain/_shared').DomainContext;

const ORIGIN = LOCAL_URLS.projects;
const handler = apiRoute(async () => ({ ok: true }), { permission: 'core.org.read' });
const domainContext = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;
const level = levelOf;

/** The task the fallback checks log hours on, made once for the matrix organization. */
const fixture = { projectId: '', taskId: '' };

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
  {
    // FB-01: project materials without the WMS are a list typed by hand. The same answer whether
    // the WMS is full, view only or locked: Projects never asks the WMS before it takes a line.
    surface: 'fallback:FB-01 manual materials',
    expected: (s) => (expectedGate(s, 'projects') === 'full' ? 'listed 12 box by hand' : NOT_APPLICABLE),
    actual: async (org) => {
      const ctx = domainContext(org);
      const line = await materials.createMaterial(ctx, fixture.projectId, {
        name: 'Corner brackets',
        quantity: 12,
        unit: 'box',
      });
      try {
        const listed = await materials.listMaterials(ctx, fixture.projectId);
        const row = listed.find((material) => material.id === line.id);
        return row ? `listed ${row.quantity} ${row.unit} by hand` : 'not saved';
      } finally {
        await materials.deleteMaterial(ctx, line.id);
      }
    },
  },
  {
    // FB-02: project labor without Crew is hours typed by hand. The same answer whether Crew is
    // full, view only or locked: Projects never asks Crew before it takes an entry.
    surface: 'fallback:FB-02 manual hours',
    expected: (s) => (expectedGate(s, 'projects') === 'full' ? 'logged 90 minutes by hand' : NOT_APPLICABLE),
    actual: async (org) => {
      const ctx = domainContext(org);
      const entry = await time.addManualTime(ctx, {
        taskId: fixture.taskId,
        minutes: 90,
        date: '2026-12-01',
      });
      try {
        const minutes = await db.execute<{ minutes: number; source: string }>(
          sql`select duration_minutes as minutes, source from pm.time_entries where id = ${entry.id} and org_id = ${org.orgId}`,
        );
        const row = minutes.rows[0];
        return row
          ? `logged ${row.minutes} minutes by ${row.source === 'manual' ? 'hand' : row.source}`
          : 'not saved';
      } finally {
        await time.deleteTimeEntry(ctx, entry.id);
      }
    },
  },
  {
    // FB-06: the Projects report is Projects' own and needs no Pulse.
    surface: 'fallback:FB-06 own report',
    expected: (s) => (expectedGate(s, 'projects') === 'locked' ? NOT_APPLICABLE : 'report on 1 project'),
    actual: async (org) => {
      const report = await getPortfolioReport(domainContext(org), { weeks: 4 });
      return report.scope.kind === 'portfolio'
        ? `report on ${report.scope.projectCount} project`
        : 'not a portfolio report';
    },
  },
];

await describeMatrix(vitest, {
  app: 'projects',
  warehouse: true,
  checks,
  setup: async (org) => {
    const ctx = domainContext(org);
    const project = await createProject(ctx, { key: 'FBK', name: 'Standalone work', visibility: 'org' });
    const task = await createTask(ctx, { projectId: project.id, title: 'Build by hand' });
    fixture.projectId = project.id;
    fixture.taskId = task.id;
  },
  beforeEach: async (org) => {
    const owner = ownerContext(org);
    const { assignments: coreAssignments } = await coreAccess(db, org.orgId, org.userId, [owner.orgRole]);
    session.current = { ...owner, coreAssignments };
  },
});
