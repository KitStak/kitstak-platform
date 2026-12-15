import { expect, it, vi } from 'vitest';
const requireProject = vi.hoisted(() => vi.fn());
vi.mock('@/server/domain', () => ({ requireProject, createTask: vi.fn(), addLink: vi.fn() }));
vi.mock('@/server/session', () => ({ getApiContext: async () => ({ org: { id: 'test' } }) }));
vi.mock('@/server/domain/_shared', () => ({ toDomainContext: () => ({}) }));
vi.mock('@/server/env', () => ({ trustedOrigins: () => ['https://portal.kitstak.test'] }));
vi.mock('@/server/plan-gate', () => ({ assertPlanAllows: async () => {}, isPlanSafeMethod: () => false }));
import { POST } from './route';

it('returns field errors for an empty task without reaching the domain', async () => {
  const response = await POST(
    new Request('https://projects.kitstak.test/api/v1/tasks', {
      method: 'POST',
      headers: { origin: 'https://portal.kitstak.test', 'content-type': 'application/json' },
      body: '{}',
    }),
    { params: Promise.resolve({}) },
  );
  expect(response.status).toBe(422);
  expect(response.headers.get('access-control-allow-origin')).toBe('https://portal.kitstak.test');
  expect(await response.json()).toMatchObject({
    error: { code: 'VALIDATION', fields: { project: expect.any(String), title: expect.any(String) } },
  });
  expect(requireProject).not.toHaveBeenCalled();
});
