import { derivePlanState, planBadgeFor, type PlanEntitlementInput } from '@kitstak/billing/plan-state';
import { accessVectors, LOCAL_URLS } from '@kitstak/config-matrix';
import { MODULES, moduleAccess, type Module } from '@kitstak/entitlements';
import { switcherApps } from '@kitstak/ui/app-switcher';
import { searchModules } from '@/lib/org-permissions';
import { expect, it, vi, beforeEach } from 'vitest';
const m = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  plan: vi.fn(),
  warehouse: vi.fn(),
  pulse: vi.fn(),
  crew: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/env', () => ({ env: { WMS_PLATFORM_ORG_SLUG: 'platform' } }));
vi.mock('@/server/db', () => ({ db: m }));
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: () => ({}) }));
vi.mock('@kitstak/billing/server', () => ({ getPlanState: m.plan }));
vi.mock('@kitstak/entitlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kitstak/entitlements')>()),
  isDevAllowAll: () => false,
}));
vi.mock('@kitstak/db/wms-tenants', () => ({ findWmsTenantSchema: m.warehouse }));
vi.mock('@kitstak/pulse-bridge', () => ({ getSetupSignals: m.pulse }));
vi.mock('@kitstak/crew-bridge', () => ({ getSetupSignals: m.crew }));
import { chosenProducts, getSetupState } from './onboarding';
const org = { id: '00000000-0000-4000-8000-000000000001', slug: 'qa' };
beforeEach(() => {
  vi.clearAllMocks();
  m.select.mockReturnValue({ from: () => ({ where: async () => [] }) });
  m.execute.mockResolvedValue({ rows: [] });
  m.warehouse.mockResolvedValue(null);
  m.pulse.mockResolvedValue(null);
  m.crew.mockImplementation((_db, { pulseDb }) => ({ crew_connect: pulseDb ? false : null }));
});
it('suppresses setup before reading progress or application data when disabled or unknown', async () => {
  m.execute
    .mockResolvedValueOnce({ rows: [{ capability: 'portal.setup_guide' }] })
    .mockRejectedValueOnce(new Error('no settings'));
  expect(await getSetupState(org)).toBeNull();
  expect(await getSetupState(org)).toBeNull();
  expect(m.select).not.toHaveBeenCalled();
  expect(m.plan).not.toHaveBeenCalled();
});
it('skips disabled and locked modules before any cross-application reads', async () => {
  m.execute.mockResolvedValueOnce({ rows: [{ capability: 'pulse.app' }] });
  m.plan.mockResolvedValue({
    trial: null,
    hasSubscription: false,
    modules: {
      pulse: { access: 'full', inPlan: true },
      crm: { access: 'locked', inPlan: true },
      wms: { access: 'locked', inPlan: true },
    },
  });
  const setup = await getSetupState(org);
  expect(setup?.products).not.toContain('pulse');
  expect(m.execute).toHaveBeenCalledTimes(1);
  expect(m.warehouse).not.toHaveBeenCalled();
  expect(m.pulse).not.toHaveBeenCalled();
});
it('keeps read-only signals available for selected modules', async () => {
  m.plan.mockResolvedValue({
    trial: null,
    hasSubscription: false,
    modules: { pulse: { access: 'read_only', inPlan: true } },
  });
  await getSetupState(org);
  expect(m.pulse).toHaveBeenCalledWith(expect.anything(), org.id);
});

it('does not grant warehouse steps from a slug when the plan omits WMS', async () => {
  m.plan.mockResolvedValue({ trial: null, hasSubscription: false, modules: {} });
  expect((await getSetupState({ ...org, slug: 'platform' }))?.products).not.toContain('wms');
});

it.each(['locked', 'read_only', 'full'] as const)(
  'gates the Crew connect signal for %s Pulse',
  async (access) => {
    m.plan.mockResolvedValue({
      trial: null,
      hasSubscription: false,
      modules: { crew: { access: 'full', inPlan: true }, pulse: { access, inPlan: true } },
    });
    const state = await getSetupState(org);
    expect(m.crew).toHaveBeenCalledWith(m, { orgId: org.id, pulseDb: access === 'locked' ? undefined : m });
    expect(state?.steps.some((step) => step.key === 'crew_connect')).toBe(access !== 'locked');
  },
);

it('hides Connect when the Crew integration is disabled even with both apps active', async () => {
  m.execute.mockResolvedValueOnce({ rows: [{ capability: 'crew.jobs.from_pulse' }] });
  m.plan.mockResolvedValue({
    trial: null,
    hasSubscription: false,
    modules: { crew: { access: 'full', inPlan: true }, pulse: { access: 'full', inPlan: true } },
  });
  const state = await getSetupState(org);
  expect(m.crew).toHaveBeenCalledWith(m, { orgId: org.id, pulseDb: undefined });
  expect(state?.steps.some((step) => step.key === 'crew_connect')).toBe(false);
});

it('T-07 aligns setup, badges, switcher and search across all 729 access vectors', async () => {
  const now = new Date('2026-03-02T00:00:00Z');
  const expired = new Date('2026-03-01T00:00:00Z');
  const vectors = accessVectors();
  expect(new Set(vectors.map((v) => MODULES.map((id) => v[id]).join(','))).size).toBe(729);
  for (const vector of vectors) {
    const label = JSON.stringify(vector);
    const entitlements = {} as Record<Module, PlanEntitlementInput | null>;
    // Manual grants, expired trials still in the plan, and absent products.
    for (const id of MODULES) {
      const row =
        vector[id] === 'full'
          ? ({ status: 'active', source: 'manual', periodEnd: null } as const)
          : vector[id] === 'read_only'
            ? ({ status: 'trialing', source: 'trial', periodEnd: expired } as const)
            : null;
      const access = moduleAccess(row && { ...row, seats: null }, now);
      expect(access, label).toBe(vector[id]);
      entitlements[id] = row && { ...row, access };
    }
    const plan = derivePlanState({
      orgId: org.id,
      mode: 'test_gateway',
      now,
      account: null,
      subscription: null,
      entitlements,
      usage: { seatsUsed: 1, pendingInvites: 0, warehousesUsed: null },
    });
    const open = MODULES.filter((id) => vector[id] !== 'locked');
    expect(chosenProducts(plan, org.slug, false), label).toEqual(open);
    m.plan.mockResolvedValueOnce(plan);
    const setup = await getSetupState(org);
    expect(setup?.products, label).toEqual(open);
    const scopes = new Set(setup?.steps.map((step) => step.scope));
    expect(
      MODULES.filter((id) => scopes.has(id)),
      label,
    ).toEqual(open);
    const keys = new Set(setup?.steps.map((step) => step.key));
    const linkable = open.includes('crm') || open.includes('wms');
    expect(keys.has('projects_connect'), label).toBe(open.includes('projects') && linkable);
    expect(keys.has('pulse_connect'), label).toBe(open.includes('pulse') && linkable);
    expect(keys.has('crew_connect'), label).toBe(open.includes('crew') && open.includes('pulse'));
    const planBadges = Object.fromEntries(MODULES.map((id) => [id, planBadgeFor(plan, id)]));
    const badges = { full: 'included', read_only: 'view_only', locked: 'not_in_plan' };
    const modules = MODULES.map((module) => {
      expect(planBadges[module], label).toBe(badges[vector[module]]);
      return { module, entitled: plan.modules[module].access !== 'locked' };
    });
    for (const role of ['owner', 'warehouse', 'billing']) {
      const visible =
        role === 'billing'
          ? []
          : role === 'warehouse'
            ? open.filter((id) => id === 'wms' || id === 'crew')
            : open;
      const apps = switcherApps({
        current: 'portal',
        urls: LOCAL_URLS,
        planBadges,
        warehouseOnly: role === 'warehouse',
        billingOnly: role === 'billing',
      });
      expect(
        apps.map((app) => app.id),
        label,
      ).toEqual(['portal', ...visible]);
      expect(searchModules(role, modules), label).toEqual(visible);
    }
    expect(searchModules('deactivated:member,owner', modules), label).toEqual([]);
  }
}, 30000);
