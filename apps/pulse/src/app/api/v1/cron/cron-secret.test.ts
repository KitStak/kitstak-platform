/**
 * CFG-10: a scheduled route works for every workspace at once, so only the scheduler may call it.
 * Without the exact secret, or with none set on the server, it answers and does no work.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ env: { CRON_SECRET: undefined as string | undefined }, work: vi.fn() }));
vi.mock('@/server/env', () => ({ env: state.env }));
vi.mock('@/server/entitlements', () => ({ orgHasPulseModule: async () => false }));
vi.mock('@/server/domain', () => ({
  runTick: state.work,
  runCleanup: state.work,
  orgsUsingPulse: state.work,
  systemContext: async () => null,
  runDueReportSchedules: async () => ({ built: 0, failed: 0 }),
}));

import { GET as cleanup } from './cleanup/route';
import { GET as reports } from './reports/route';
import { GET as tick } from './tick/route';

const SECRET = 'cron-test-secret';
const call = (route: (request: Request) => Promise<Response>, authorization?: string) =>
  route(new Request('http://localhost:3000/', { headers: authorization ? { authorization } : {} }));

describe.each([
  ['tick', tick],
  ['cleanup', cleanup],
  ['reports', reports],
])('%s without the scheduler secret', (_name, route) => {
  beforeEach(() => {
    state.env.CRON_SECRET = SECRET;
    state.work.mockReset().mockResolvedValue([]);
  });

  it.each([
    ['no header', undefined],
    ['a wrong secret of the same length', `Bearer ${'x'.repeat(SECRET.length)}`],
    ['the start of the secret', `Bearer ${SECRET.slice(0, -1)}`],
    ['the secret with more after it', `Bearer ${SECRET}x`],
    ['the secret without Bearer', SECRET],
  ])('refuses %s and does no work', async (_case, authorization) => {
    expect((await call(route, authorization)).status).toBe(401);
    expect(state.work).not.toHaveBeenCalled();
  });

  it('refuses every caller while no secret is set', async () => {
    state.env.CRON_SECRET = undefined;
    for (const authorization of [undefined, 'Bearer ', 'Bearer undefined', `Bearer ${SECRET}`])
      expect((await call(route, authorization)).status).toBe(503);
    expect(state.work).not.toHaveBeenCalled();
  });

  it('works for the scheduler', async () => {
    expect((await call(route, `Bearer ${SECRET}`)).status).toBe(200);
    expect(state.work).toHaveBeenCalledOnce();
  });
});
