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
import { getSetupState } from './onboarding';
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
