// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, apiRequest, buildUrl, resetApiClientForTests } from '@/lib/api-client';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('apiFetch', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    resetApiClientForTests();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('unwraps the success envelope and keeps meta', async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { success: true, data: [{ id: 1 }], meta: { total: 1, page: 1, pageSize: 100 } }),
    );
    const res = await apiRequest<{ id: number }[]>('/api/orders', {
      query: { q: 'SO', page: 2, empty: '', list: ['a', 'b'] },
    });
    expect(res.data).toEqual([{ id: 1 }]);
    expect(res.meta?.total).toBe(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/orders?q=SO&page=2&list=a&list=b');
  });

  it('throws ApiError with code, status and field errors', async () => {
    fetchMock.mockResolvedValueOnce(
      json(400, {
        success: false,
        error: 'Invalid input',
        code: 'VALIDATION',
        fieldErrors: { name: ['Required'] },
        requestId: 'r1',
      }),
    );
    const err = await apiFetch('/api/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const apiErr = err as ApiError;
    expect([apiErr.code, apiErr.status, apiErr.message, apiErr.requestId]).toEqual([
      'VALIDATION',
      400,
      'Invalid input',
      'r1',
    ]);
    expect(apiErr.fieldMessage('name')).toBe('Required');
  });

  it('reads the API error contract, with or without the older keys next to it', async () => {
    const error = { code: 'VALIDATION', message: 'Invalid input', fields: { name: 'Required' } };
    fetchMock.mockResolvedValueOnce(
      json(400, {
        success: false,
        error,
        code: 'VALIDATION',
        fieldErrors: { name: ['Required', 'Too short'] },
        requestId: 'r1',
        planUrl: 'https://portal.test/plan',
      }),
    );
    const full = (await apiFetch('/api/x').catch((e: unknown) => e)) as ApiError;
    expect([full.code, full.status, full.message, full.requestId, full.planUrl]).toEqual([
      'VALIDATION',
      400,
      'Invalid input',
      'r1',
      'https://portal.test/plan',
    ]);
    expect(full.fieldErrors).toEqual({ name: ['Required', 'Too short'] });

    fetchMock.mockResolvedValueOnce(json(400, { success: false, error }));
    const bare = (await apiFetch('/api/x').catch((e: unknown) => e)) as ApiError;
    expect([bare.code, bare.message, bare.fieldMessage('name')]).toEqual([
      'VALIDATION',
      'Invalid input',
      'Required',
    ]);
  });

  it('says what kind of failure it was and what to do next, as every KitStak client does', () => {
    const read = (status: number) => {
      const error = new ApiError({ code: 'X', message: 'Message.', status });
      return [error.status, error.kind, error.recovery];
    };
    expect(read(402)).toEqual([402, 'plan', 'change_plan']);
    expect(read(404)).toEqual([404, 'not_found', 'none']);
    expect(read(409)).toEqual([409, 'conflict', 'reload']);
    expect(read(0)).toEqual([0, 'unavailable', 'retry_later']);
    // Getters on the class: a copy or a log of the error is unchanged.
    expect({ ...new ApiError({ code: 'X', message: 'Message.', status: 409 }) }).toEqual({
      name: 'ApiError',
      code: 'X',
      status: 409,
      fieldErrors: {},
      requestId: undefined,
      planUrl: undefined,
    });
  });

  it('mutations carry no CSRF token header (retired — same-origin check server-side)', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { success: true, data: { ok: true } }));
    await apiFetch('/api/x', { method: 'POST', body: { a: 1 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
    expect(init.body).toBe('{"a":1}');
    expect(init.credentials).toBe('same-origin');
  });

  it('requires fresh confirmation even for /api/me, and respects suppression', async () => {
    window.history.pushState({}, '', '/orders?tab=open');
    let assigned = '';
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...original,
        pathname: '/orders',
        search: '?tab=open',
        set href(v: string) {
          assigned = v;
        },
        get href() {
          return assigned;
        },
      },
    });
    try {
      const denied = () =>
        json(401, { success: false, error: 'Authentication required', code: 'UNAUTHENTICATED' });
      fetchMock
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(json(200, { success: true, data: {} }));
      await expect(apiFetch('/api/custom-fields')).rejects.toMatchObject({ status: 401 });
      expect(assigned).toBe('');
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/custom-fields', '/api/me', '/api/me']);
      expect(fetchMock.mock.calls[1]?.[1]?.cache).toBe('no-store');

      fetchMock
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(new Response('upstream', { status: 401 }));
      await expect(apiFetch('/api/me')).rejects.toMatchObject({ status: 401 });
      expect(assigned).toBe('');

      fetchMock
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(denied())
        .mockResolvedValueOnce(denied());
      await expect(apiFetch('/api/me')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
      expect(assigned).toBe('/login?next=%2Forders%3Ftab%3Dopen');
      assigned = '';
      fetchMock.mockResolvedValueOnce(json(401, { success: false, error: 'x', code: 'UNAUTHENTICATED' }));
      await expect(apiFetch('/api/me', { skipAuthRedirect: true })).rejects.toBeInstanceOf(ApiError);
      expect(assigned).toBe('');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('maps network failures and non-JSON responses', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiFetch('/api/x')).rejects.toMatchObject({ code: 'NETWORK', status: 0 });
    fetchMock.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 502 }));
    await expect(apiFetch('/api/x')).rejects.toMatchObject({ code: 'INTERNAL', status: 502 });
  });

  it('builds URLs with existing query strings', () => {
    expect(buildUrl('/api/x?a=1', { b: 2 })).toBe('/api/x?a=1&b=2');
    expect(buildUrl('/api/x', '?f.status=in:Open')).toBe('/api/x?f.status=in:Open');
  });
});
