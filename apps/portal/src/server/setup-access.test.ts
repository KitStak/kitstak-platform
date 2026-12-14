import { expect, it, vi, beforeEach } from 'vitest';
const m = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  plan: vi.fn(),
  warehouse: vi.fn(),
  pulse: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/server/env', () => ({ env: {} }));
vi.mock('@/server/db', () => ({ db: m }));
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: () => ({}) }));
vi.mock('@kitstak/billing/server', () => ({ getPlanState: m.plan }));
vi.mock('@kitstak/entitlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kitstak/entitlements')>()),
  isDevAllowAll: () => false,
}));
vi.mock('@kitstak/db/wms-tenants', () => ({ findWmsTenantSchema: m.warehouse }));
vi.mock('@kitstak/pulse-bridge', () => ({ getSetupSignals: m.pulse }));
import { getSetupState } from './onboarding';
const org = { id: '00000000-0000-4000-8000-000000000001', slug: 'qa' };
beforeEach(() => {
  vi.clearAllMocks();
  m.select.mockReturnValue({ from: () => ({ where: async () => [] }) });
  m.execute.mockResolvedValue({ rows: [] });
  m.warehouse.mockResolvedValue(null);
  m.pulse.mockResolvedValue(null);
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
