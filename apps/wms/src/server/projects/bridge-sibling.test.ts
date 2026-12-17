/**
 * Projects inside the WMS under the sibling rule (CR-4, F-127): the task panel, the client's
 * projects and the kit's programs are reads, so a view only Projects still shows them, read only.
 * The pickers, "Create task" and unlink write into Projects and need it at full access; a locked
 * Projects is off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';

const hooks = vi.hoisted(() => ({ org: vi.fn(), emit: vi.fn() }));
vi.mock('@/server/tenancy/registry', () => ({ orgIdForDb: hooks.org }));
type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({ access: 'full' as Access, created: 0, removed: 0, pickers: 0 }));

const WORK = {
  projects: [{ id: 'p1', name: 'Launch' }],
  tasks: [{ id: 't1', linkId: 'l1', key: 'OPS-1', done: false }],
  openTasks: 1,
};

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
vi.mock('@kitstak/pm-bridge', () => ({
  pmAvailability: async () => ({ installed: true, events: true }),
  rowsOf: (result: { rows: unknown[] }) => result.rows,
  isBridgeError: () => false,
  listLinkedWork: async () => WORK,
  listProgramsForKit: async () => ({ available: true, programs: [{ id: 'g1' }] }),
  listWritableProjects: async () => {
    mocks.pickers += 1;
    return [{ id: 'p1' }];
  },
  listOrgPeople: async () => [],
  createTaskFromExternal: async () => {
    mocks.created += 1;
    return { task: { id: 't2' } };
  },
  removeLink: async () => {
    mocks.removed += 1;
  },
  emitRecordStatusChange: hooks.emit,
}));

const { createRecordTask, getClientProjects, getProductPrograms, getProjectOptions, getRecordProjects } =
  await import('./bridge');

const ORDER = '22222222-2222-4222-8222-222222222222';
const row = { id: ORDER, code: 'WO-1', status: 'Open', type: 'Kitting', coreItemId: null, clientId: null };
const db = {
  execute: async () => ({ rows: [{ ok: true }] }),
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
} as unknown as AppDb;
const auth = { user: { id: '55555555-5555-4555-8555-555555555555' }, scope: {} } as unknown as AuthContext;
const ORIGIN = 'https://wms.test';
const task = { projectId: 'p1', title: 'Check the kit' };

describe('Projects in the WMS by Projects access', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.created = 0;
    mocks.removed = 0;
    mocks.pickers = 0;
  });

  it('a full Projects shows the work and takes a new task', async () => {
    expect(await getRecordProjects(db, auth, 'wms_work_order', ORDER, ORIGIN)).toMatchObject({
      available: true,
      readOnly: false,
      work: WORK,
    });
    expect((await getProjectOptions(db, auth)).projects).toHaveLength(1);
    await createRecordTask(db, auth, 'wms_work_order', ORDER, ORIGIN, task);
    expect(mocks.created).toBe(1);
  });

  it('a view only Projects still shows the panel, the client strip and programs, read only (AF-18)', async () => {
    mocks.access = 'read_only';
    expect(await getRecordProjects(db, auth, 'wms_work_order', ORDER, ORIGIN)).toMatchObject({
      available: true,
      reason: null,
      readOnly: true,
      work: WORK,
    });
    expect(await getClientProjects(db, auth, ORDER)).toMatchObject({ available: true, readOnly: true });
    expect((await getProductPrograms(db, auth, ORDER)).available).toBe(true);
  });

  it('a view only Projects offers no pickers and refuses a new task, saying why', async () => {
    mocks.access = 'read_only';
    expect(await getProjectOptions(db, auth)).toEqual({ projects: [], people: [] });
    expect(mocks.pickers).toBe(0);
    await expect(createRecordTask(db, auth, 'wms_work_order', ORDER, ORIGIN, task)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: expect.stringContaining('view only'),
    });
    expect(mocks.created).toBe(0);
  });

  it('a locked Projects hides everything and says it is not in the plan', async () => {
    mocks.access = 'locked';
    expect(await getRecordProjects(db, auth, 'wms_work_order', ORDER, ORIGIN)).toMatchObject({
      available: false,
      reason: 'not_licensed',
      readOnly: false,
    });
    expect((await getClientProjects(db, auth, ORDER)).available).toBe(false);
    expect((await getProductPrograms(db, auth, ORDER)).available).toBe(false);
    await expect(createRecordTask(db, auth, 'wms_work_order', ORDER, ORIGIN, task)).rejects.toMatchObject({
      code: 'ENTITLEMENT_MISSING',
    });
    expect(mocks.created).toBe(0);
  });
});

it('skips unregistered warehouse schemas and propagates outbox failures', async () => {
  const { notifyProjectsOfStatusChange } = await import('./bridge');
  const publish = () =>
    notifyProjectsOfStatusChange(db, {
      entityType: 'work_order',
      entityId: 'w1',
      before: 'Draft',
      after: 'Open',
      userId: null,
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
    const { notifyProjectsOfStatusChange } = await import('./bridge');
    const publish = () =>
      notifyProjectsOfStatusChange(db, {
        entityType: 'work_order',
        entityId: 'w1',
        before: 'Draft',
        after: 'Open',
        userId: null,
      });
    mocks.access = level;
    hooks.emit.mockClear();
    hooks.org.mockResolvedValueOnce('11111111-1111-4111-8111-111111111111');
    await publish();
    expect(hooks.emit).toHaveBeenCalledTimes(level === 'read_only' ? 1 : 0);
  },
);
