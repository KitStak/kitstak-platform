import { it, expect, beforeEach, vi } from 'vitest';
import { recipeActor } from './recipe-actor';
const mocks = vi.hoisted(() => ({ read: vi.fn(), feature: vi.fn(), level: vi.fn() }));
vi.mock('@/server/db', () => ({ db: { execute: mocks.read } }));
vi.mock('@/server/entitlements', () => ({
  projectFeatureEnabled: mocks.feature,
  orgSiblingLevel: mocks.level,
}));
const ctx = {
  orgId: 'tenant',
  orgSlug: 'qa',
  userId: 'scheduler',
  orgRole: 'owner',
  userName: 'Scheduler',
  actorKind: 'integration',
} as const;
const trigger = { orgId: 'tenant', createdBy: 'creator', kind: 'crm_deal_won' } as const;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue({ rows: [{ role: 'member' }] });
  mocks.feature.mockResolvedValue(true);
  mocks.level.mockResolvedValue('full');
});
it('uses the current member role and never the scheduler owner role', async () => {
  expect(await recipeActor(ctx, trigger)).toMatchObject({
    userId: 'creator',
    orgRole: 'member',
    actorKind: 'user',
    automationDepth: 1,
  });
  expect(mocks.level).toHaveBeenCalledWith('tenant', 'projects', 'write', 'crm.projects.deal_won');
});
it('requires a same-tenant creator and both automation switches before looking up membership', async () => {
  expect(await recipeActor(ctx, { ...trigger, orgId: 'another' })).toBeNull();
  expect(await recipeActor(ctx, { ...trigger, createdBy: null })).toBeNull();
  mocks.feature.mockResolvedValueOnce(false);
  expect(await recipeActor(ctx, trigger)).toBeNull();
  mocks.level.mockResolvedValueOnce('off');
  expect(await recipeActor(ctx, trigger)).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});
it.each(['deactivated:owner', 'viewer', 'guest', 'unknown'])('holds recipes for %s', async (role) => {
  mocks.read.mockResolvedValueOnce({ rows: [{ role }] });
  expect(await recipeActor(ctx, trigger)).toBeNull();
});
it.each([
  ['crm_deal_won', 'crm', 'projects.crm.deals'],
  ['wms_receipt_discrepancy', 'wms', 'projects.inventory.availability'],
  ['wms_count_variance', 'wms', 'projects.inventory.availability'],
] as const)(
  'rejects revoked source access for %s before membership reads',
  async (kind, module, capability) => {
    for (const level of ['off', 'read_only']) {
      mocks.level.mockResolvedValueOnce(level);
      expect(await recipeActor(ctx, { ...trigger, kind })).toBeNull();
      expect(mocks.level).toHaveBeenCalledWith('tenant', module, 'write', capability);
    }
    expect(mocks.read).not.toHaveBeenCalled();
  },
);
it('denies missing and conflicting memberships for WMS recipes too', async () => {
  for (const rows of [[], [{ role: 'owner' }, { role: 'viewer' }]]) {
    mocks.read.mockResolvedValueOnce({ rows });
    expect(await recipeActor(ctx, { ...trigger, kind: 'wms_count_variance' })).toBeNull();
  }
});
