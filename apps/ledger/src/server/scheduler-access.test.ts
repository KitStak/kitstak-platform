import { it, expect, vi } from 'vitest';
const config = vi.hoisted(() => ({ CRON_SECRET: 'scheduler-test', HEALTH_TOKEN: 'health-test' }));
vi.mock('@/server/env', () => ({ env: config }));
const job = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@/server/domain/cron', () => ({ runTick: job, runCleanup: job }));
import { GET as task0 } from '@/app/api/v1/cron/cleanup/route';
import { GET as task1 } from '@/app/api/v1/cron/tick/route';
const url = 'https://qa.invalid';
it.each([
  ['cleanup', task0],
  ['tick', task1],
] as const)('%s refuses unsigned requests before any jobs run', async (_, run) => {
  job.mockClear();
  for (const authorization of ['', 'Bearer scheduler-fake']) {
    expect((await run(new Request(url, { headers: { authorization } }))).status).toBe(401);
  }
  expect(job).not.toHaveBeenCalled();
  expect((await run(new Request(url, { headers: { authorization: 'Bearer scheduler-test' } }))).status).toBe(
    200,
  );
  expect(job).toHaveBeenCalledTimes(1);
});
vi.mock('@/server/db', () => ({ db: { execute: async () => ({ rows: [] }) } }));
vi.mock('@/server/db/system', () => ({ dbGuardStatus: async () => ({ on: true, active: true }) }));
import { GET as health } from '@/app/api/health/route';
it('limits health details to the configured token', async () => {
  for (const token of ['', 'health-fake']) {
    const res = await health(new Request(url, { headers: { 'x-health-token': token } }));
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json()).sort()).toEqual(['app', 'database', 'status']);
  }
  const res = await health(new Request(url, { headers: { 'x-health-token': 'health-test' } }));
  expect(await res.json()).toMatchObject({ guard: { active: true } });
});
