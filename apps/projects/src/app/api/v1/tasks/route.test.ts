/** F-238: a task with a missing or wrong field is a 422 that names the field, not a server error. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createTask, createLinkedTask, requireProject } = vi.hoisted(() => ({
  createTask: vi.fn(async () => ({ number: 7 })),
  createLinkedTask: vi.fn(),
  requireProject: vi.fn(async () => ({ project: { id: 'p1', key: 'OPS' } })),
}));
vi.mock('@/server/domain', () => ({ createTask, createLinkedTask, requireProject }));
vi.mock('@/server/session', () => ({
  getApiContext: vi.fn(async () => ({
    user: { id: 'u1', name: 'Ada Lovelace' },
    org: { id: 'o1', slug: 'acme' },
    orgRole: 'owner',
    coreAssignments: [],
  })),
  auditDenied: vi.fn(),
}));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: vi.fn(), isPlanSafeMethod: () => false }));
vi.mock('@/server/request-permission', () => ({ requirePermission: vi.fn() }));
vi.mock('@/server/entitlements', () => ({ orgSiblingLevel: vi.fn() }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => ['https://projects.kitstak.test'] }));
vi.mock('@kitstak/db/request-pool', () => ({ runRequest: (work: unknown) => work }));

const { POST } = await import('./route');
const post = (body: unknown) =>
  POST(
    new Request('https://projects.kitstak.test/api/v1/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://projects.kitstak.test' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) },
  );

beforeEach(() => vi.clearAllMocks());

describe('POST /api/v1/tasks', () => {
  it('names the fields that are missing or wrong and creates nothing', async () => {
    const response = await post({ title: ' ', link: { targetType: 'nope', targetId: 'x' } });
    expect(response.status).toBe(422);
    const { error } = (await response.json()) as { error: { code: string; fields: Record<string, string> } };
    expect(error.code).toBe('VALIDATION');
    expect(Object.keys(error.fields).sort()).toEqual(['link.targetType', 'project', 'title']);
    expect(requireProject).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
  });

  it('still creates a task from a complete body', async () => {
    const response = await post({ project: 'OPS', title: 'Pack the kits' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { task: { number: 7 }, link: null, url: '/p/OPS/7' } });
  });
});
