/** /api/me refresh cascade: invalidating apps / clients / warehouses queries also invalidates ["me"] (admin-settings REQ-F1). */
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api-client';
import { cascadesToMe, createQueryClient, shouldRetry } from '@/lib/query-client';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('me cascade', () => {
  it('matches only the dependent key roots', () => {
    expect(cascadesToMe(['apps'])).toBe(true);
    expect(cascadesToMe(['clients', { page: 1 }])).toBe(true);
    expect(cascadesToMe(['warehouses'])).toBe(true);
    expect(cascadesToMe(['me'])).toBe(false);
    expect(cascadesToMe(['orders'])).toBe(false);
    expect(cascadesToMe([])).toBe(false);
  });

  it('invalidating an apps query marks /api/me stale; unrelated keys do not', async () => {
    const client = createQueryClient();
    client.setQueryData(['me'], { ok: 1 });
    client.setQueryData(['apps'], []);
    client.setQueryData(['orders'], []);

    await client.invalidateQueries({ queryKey: ['orders'] });
    await tick();
    expect(client.getQueryState(['me'])?.isInvalidated).toBe(false);

    await client.invalidateQueries({ queryKey: ['apps'] });
    await tick();
    expect(client.getQueryState(['me'])?.isInvalidated).toBe(true);
  });
});

describe('the retry rule (MAINT-07)', () => {
  const tries = (error: unknown) => [0, 1, 2].filter((failures) => shouldRetry(failures, error)).length;
  const failed = (status: number, code = 'X') => tries(new ApiError({ code, message: 'Message.', status }));

  it('asks twice more when nothing answered, once more when the server failed, and else never', () => {
    expect(failed(0, 'NETWORK')).toBe(2);
    expect([500, 502, 503, 504].map((status) => failed(status))).toEqual([1, 1, 1, 1]);
    expect(failed(0, 'TIMEOUT')).toBe(0);
    for (const status of [200, 400, 401, 402, 403, 404, 409, 422, 429])
      expect([status, failed(status)]).toEqual([status, 0]);
    expect(tries(new Error('Not an answer of the API'))).toBe(0);
  });
});
