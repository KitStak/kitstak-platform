/**
 * Slow saves (fix list F-44, KS-25). Task edits that the screen already shows optimistically and
 * refetches on its own do not re-render the whole app layout, and a save slower than a second is
 * logged with its action name and duration only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));
vi.mock('@/server/session', () => ({
  requireActionContext: vi.fn(async () => ({
    session: null,
    user: { id: '00000000-0000-4000-8000-000000000001', name: 'Ada Lovelace', email: 'ada@example.com' },
    org: { id: '00000000-0000-4000-8000-000000000002', slug: 'acme', name: 'Acme' },
    orgRole: 'owner',
    coreAssignments: [{ app: 'core', role: 'core.owner', permissions: ['core.org.read'] }],
    orgs: [],
  })),
}));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: vi.fn(async () => undefined) }));
vi.mock('@/server/domain/access', () => ({
  requireTask: vi.fn(),
  requireProject: vi.fn(),
  requireOrg: vi.fn(),
}));
const done = vi.fn(async () => ({ id: 'task' }));
vi.mock('@/server/domain', () => ({
  addDependency: done,
  addTaskLabel: done,
  bulkUpdateTasks: done,
  createSubtask: done,
  createTask: done,
  deleteTasks: done,
  duplicateTask: done,
  moveTask: done,
  moveTaskToProject: done,
  removeDependency: done,
  removeTaskLabel: done,
  restoreTasks: done,
  setTaskDone: done,
  setTaskLabels: done,
  setWatching: done,
  updateTask: done,
}));

const { runAction, SLOW_ACTION_MS } = await import('./_action');
const actions = await import('./tasks');
const { z } = await import('zod');

const TASK = '00000000-0000-4000-8000-0000000000aa';
const LABEL = '00000000-0000-4000-8000-0000000000bb';
const PROJECT = '00000000-0000-4000-8000-0000000000cc';

beforeEach(() => {
  revalidatePath.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('task edits skip the layout re-render', () => {
  const edits: [string, () => Promise<{ ok: boolean }>][] = [
    ['updateTaskAction', () => actions.updateTaskAction({ taskId: TASK, patch: { title: 'New title' } })],
    [
      'bulkUpdateTasksAction',
      () => actions.bulkUpdateTasksAction({ taskIds: [TASK], patch: { priority: 'high' } }),
    ],
    [
      'moveTaskAction',
      () =>
        actions.moveTaskAction({ taskId: TASK, position: 'a0' } as Parameters<
          typeof actions.moveTaskAction
        >[0]),
    ],
    ['setTaskDoneAction', () => actions.setTaskDoneAction({ taskId: TASK, done: true })],
    ['setTaskLabelsAction', () => actions.setTaskLabelsAction({ taskId: TASK, labelIds: [LABEL] })],
    ['setWatchingAction', () => actions.setWatchingAction({ taskId: TASK, watching: true })],
  ];
  for (const [name, run] of edits) {
    it(`${name} does not call revalidatePath`, async () => {
      const result = await run();
      expect(result.ok).toBe(true);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it('creating a task still revalidates the layout', async () => {
    const result = await actions.createTaskAction({ projectId: PROJECT, title: 'Pack kits' });
    expect(result.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });
});

describe('slow action log', () => {
  it('logs the action name and duration when a save takes over a second', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValueOnce(1_000).mockReturnValueOnce(1_000 + SLOW_ACTION_MS + 250);
    await runAction(z.object({}), {}, async () => 'ok', {
      permission: 'core.org.read',
      name: 'updateTask',
      revalidate: false,
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('[projects] slow action', { action: 'updateTask', ms: 1250, ok: true });
    // Nothing about the person or the input is logged.
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/Ada|ada@example|acme/);
  });

  it('stays quiet for a fast save', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValueOnce(1_000).mockReturnValueOnce(1_000 + SLOW_ACTION_MS);
    await runAction(z.object({}), {}, async () => 'ok', {
      permission: 'core.org.read',
      name: 'updateTask',
      revalidate: false,
    });
    expect(info).not.toHaveBeenCalled();
  });

  it('logs a slow failed save too', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValueOnce(0).mockReturnValueOnce(4_000);
    const result = await runAction(
      z.object({}),
      {},
      async () => {
        throw new Error('boom');
      },
      { permission: 'core.org.read', name: 'moveTask' },
    );
    expect(result.ok).toBe(false);
    expect(info).toHaveBeenCalledWith('[projects] slow action', { action: 'moveTask', ms: 4000, ok: false });
  });
});
