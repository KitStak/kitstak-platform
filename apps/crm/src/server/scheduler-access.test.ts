import { it, expect, vi } from 'vitest';
const config = vi.hoisted(() => ({ CRON_SECRET: 'scheduler-test', HEALTH_TOKEN: 'health-test' }));
vi.mock('@/server/env', () => ({ env: config }));
const job = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const refresh = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/server/services/account-activity', () => ({ drainAccountActivity: refresh }));
vi.mock('@/server/services/notification-emails', () => ({ deliverNotificationEmails: job }));
import { GET as task0 } from '@/app/api/v1/cron/notification-emails/route';
const url = 'https://qa.invalid';
it.each([['notification-emails', task0]] as const)(
  '%s refuses unsigned requests before any jobs run',
  async (_, run) => {
    job.mockClear();
    for (const authorization of ['', 'Bearer scheduler-fake']) {
      expect((await run(new Request(url, { headers: { authorization } }))).status).toBe(401);
    }
    expect(job).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(
      (await run(new Request(url, { headers: { authorization: 'Bearer scheduler-test' } }))).status,
    ).toBe(200);
    expect(job).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  },
);
