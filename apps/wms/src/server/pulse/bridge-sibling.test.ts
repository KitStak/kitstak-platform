/**
 * Pulse inside the WMS under the sibling rule (CR-4, F-127): the work order's job profit and the
 * client's profit are reads, so a view only Pulse still shows them, read only: no logging, no new
 * job, whatever the person's Pulse role allows. A locked Pulse is off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';

const hooks = vi.hoisted(() => ({ org: vi.fn(), emit: vi.fn() }));
vi.mock('@/server/tenancy/registry', () => ({ orgIdForDb: hooks.org }));
type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({ access: 'full' as Access }));

vi.mock('@/server/auth/credentials', () => ({
  warehouseOrgId: async () => '11111111-1111-4111-8111-111111111111',
}));
vi.mock('@/server/auth/scope', () => ({ assertInScope: () => undefined }));
vi.mock('@/server/auth/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    wmsSiblingLevel: async (_db: unknown, _org: string, _module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access, use),
  };
});
vi.mock('@kitstak/pulse-bridge', () => ({
  pulseAvailability: async () => ({ installed: true }),
  lastDays: () => ({ from: '2026-11-11', to: '2026-12-11' }),
  emitBridgeEvent: hooks.emit,
  pulseUrls: () => ({
    path: (p: string) => `https://pulse.test${p}`,
    log: (n: string) => `https://pulse.test/log/${n}`,
    newJobFromWorkOrder: () => 'https://pulse.test/new',
  }),
  getJobsForRecord: async () => ({
    available: true,
    moneyHidden: false,
    access: { canLog: true, canManageJobs: true },
    jobs: [{ id: 'j1', number: 'J-1', path: '/jobs/J-1' }],
  }),
  getClientProfit: async () => ({
    available: true,
    moneyHidden: false,
    client: { id: 'c1', name: 'Glow', path: '/clients/c1' },
    period: { revenueCents: 1000 },
    openJobs: 1,
    atRisk: 0,
    losing: 0,
    jobs: [],
  }),
}));

const { getClientPulse, getWorkOrderPulse } = await import('./bridge');

const ID = '22222222-2222-4222-8222-222222222222';
const row = { id: ID, code: 'WO-1', status: 'Open', requestedQty: 10, processedQty: 2 };
const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
} as unknown as AppDb;
const auth = { user: { id: '55555555-5555-4555-8555-555555555555' }, scope: {} } as unknown as AuthContext;

describe('Pulse in the WMS by Pulse access', () => {
  beforeEach(() => {
    mocks.access = 'full';
  });

  it('a full Pulse keeps the actions the role allows', async () => {
    expect(await getWorkOrderPulse(db, auth, ID)).toMatchObject({
      available: true,
      readOnly: false,
      canLog: true,
      canManageJobs: true,
      createJobUrl: 'https://pulse.test/new',
    });
    expect(await getClientPulse(db, auth, ID)).toMatchObject({ available: true, readOnly: false });
  });

  it('a view only Pulse shows the job and the client profit with every action off (AF-18)', async () => {
    mocks.access = 'read_only';
    const job = await getWorkOrderPulse(db, auth, ID);
    expect(job).toMatchObject({
      available: true,
      readOnly: true,
      canLog: false,
      canManageJobs: false,
      createJobUrl: null,
    });
    expect(job.jobs).toHaveLength(1);
    expect(await getClientPulse(db, auth, ID)).toMatchObject({
      available: true,
      readOnly: true,
      client: { name: 'Glow' },
    });
  });

  it('a locked Pulse is not licensed and shows nothing', async () => {
    mocks.access = 'locked';
    expect(await getWorkOrderPulse(db, auth, ID)).toMatchObject({
      available: false,
      reason: 'not_licensed',
      jobs: [],
      createJobUrl: null,
    });
    expect(await getClientPulse(db, auth, ID)).toMatchObject({ available: false, reason: 'not_licensed' });
  });
});

it('skips unregistered warehouse schemas and propagates outbox failures', async () => {
  const { notifyPulseOfWorkOrderChange } = await import('./bridge');
  const publish = () =>
    notifyPulseOfWorkOrderChange(db, {
      entityType: 'work_order',
      entityId: 'w1',
      status: 'Open',
      processedQty: 1,
    });
  mocks.access = 'full';
  hooks.org.mockResolvedValueOnce(null);
  await publish();
  expect(hooks.emit).not.toHaveBeenCalled();
  hooks.org.mockResolvedValueOnce('11111111-1111-4111-8111-111111111111');
  hooks.emit.mockRejectedValueOnce(new Error('outbox unavailable'));
  await expect(publish()).rejects.toThrow('outbox unavailable');
});

it.each(['locked', 'read_only'] as const)(
  'checks %s access before queueing a status change in Core',
  async (level) => {
    const { notifyPulseOfWorkOrderChange } = await import('./bridge');
    const publish = () =>
      notifyPulseOfWorkOrderChange(db, {
        entityType: 'work_order',
        entityId: 'w1',
        status: 'Open',
        processedQty: 1,
      });
    mocks.access = level;
    hooks.emit.mockClear();
    hooks.org.mockResolvedValueOnce('11111111-1111-4111-8111-111111111111');
    await publish();
    expect(hooks.emit).toHaveBeenCalledTimes(level === 'read_only' ? 1 : 0);
  },
);
