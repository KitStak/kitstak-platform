/**
 * Pins what the browser API helper in `src/lib/api-client.ts` sends and throws, so a move of the
 * helper (T-13) or a later edit cannot change a request, an answer or an error without a failing test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiGet, apiGetPage, apiPath, apiPost } from './api-client';

type FetchArgs = [input: string, init?: RequestInit];
const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>();
vi.stubGlobal('fetch', fetchMock);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const thrown = async (work: Promise<unknown>): Promise<Record<string, unknown>> => {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiClientError);
  expect(error).toBeInstanceOf(Error);
  const found = error as ApiClientError;
  return {
    name: found.name,
    code: found.code,
    message: found.message,
    status: found.status,
    fields: found.fields,
  };
};

afterEach(() => fetchMock.mockReset());

describe('the browser API helper, pinned', () => {
  it('sends a same origin read that is never cached, and answers the data', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [1, 2] }));
    await expect(apiGet('/api/v1/jobs', { headers: { 'X-A': '1' } })).resolves.toEqual([1, 2]);
    expect(fetchMock.mock.calls).toEqual([
      [
        '/api/v1/jobs',
        { credentials: 'same-origin', cache: 'no-store', headers: { 'X-A': '1' }, method: 'GET' },
      ],
    ]);
  });

  it('lets the caller override the defaults but not the method', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: null }));
    await apiGet('/x', { cache: 'force-cache', credentials: 'include', method: 'DELETE' });
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      credentials: 'include',
      cache: 'force-cache',
      method: 'GET',
    });
  });

  it('posts JSON with the content type, keeping the headers of the caller', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: { id: 'a' } }));
    await expect(apiPost('/api/v1/jobs', { name: 'A' }, { headers: { 'X-A': '1' } })).resolves.toEqual({
      id: 'a',
    });
    expect(fetchMock.mock.calls).toEqual([
      [
        '/api/v1/jobs',
        {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'X-A': '1' },
          method: 'POST',
          body: '{"name":"A"}',
        },
      ],
    ]);
  });

  it('answers undefined for a success with no data', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(apiGet('/x')).resolves.toBeUndefined();
  });

  it('answers a page with its meta, and null when the route sends none', async () => {
    fetchMock.mockResolvedValueOnce(json({ data: [1], meta: { total: 9 } }));
    await expect(apiGetPage('/x')).resolves.toEqual({ data: [1], meta: { total: 9 } });
    fetchMock.mockResolvedValueOnce(json({ data: [1] }));
    await expect(apiGetPage('/x')).resolves.toEqual({ data: [1], meta: null });
    expect(fetchMock.mock.calls[0]).toEqual([
      '/x',
      { credentials: 'same-origin', cache: 'no-store', method: 'GET' },
    ]);
  });

  it('throws the error of the server, word for word', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        { error: { code: 'VALIDATION', message: 'Give the job a name.', fields: { name: 'Required.' } } },
        422,
      ),
    );
    expect(await thrown(apiPost('/x', {}))).toEqual({
      name: 'ApiClientError',
      code: 'VALIDATION',
      message: 'Give the job a name.',
      status: 422,
      fields: { name: 'Required.' },
    });
  });

  it('throws on an error body even with a 200, and on a failed status even with data', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ error: { code: 'CONFLICT', message: 'Changed by someone else.' } }),
    );
    expect(await thrown(apiGet('/x'))).toMatchObject({ code: 'CONFLICT', status: 200 });
    fetchMock.mockResolvedValueOnce(json({ data: 1 }, 500));
    expect(await thrown(apiGet('/x'))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      status: 500,
      fields: undefined,
    });
  });

  it('throws a plain error for an answer that is not JSON, or is JSON null', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await thrown(apiGet('/x'))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      status: 502,
      fields: undefined,
    });
    fetchMock.mockResolvedValueOnce(new Response('', { status: 200 }));
    expect(await thrown(apiGet('/x'))).toMatchObject({ code: 'INTERNAL', status: 200 });
    fetchMock.mockResolvedValueOnce(json(null));
    expect(await thrown(apiGet('/x'))).toMatchObject({ code: 'INTERNAL', status: 200 });
    fetchMock.mockResolvedValueOnce(json({ error: {} }, 401));
    expect(await thrown(apiGet('/x'))).toEqual({
      name: 'ApiClientError',
      code: 'INTERNAL',
      message: 'Something went wrong. Please try again.',
      status: 401,
      fields: undefined,
    });
  });

  it('throws a network error with status 0 when the request never arrives', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await thrown(apiGet('/x'))).toEqual({
      name: 'ApiClientError',
      code: 'NETWORK_ERROR',
      message: 'We couldn\u2019t reach KitStak. Check your connection and try again.',
      status: 0,
      fields: undefined,
    });
  });

  it('keeps the four argument constructor', () => {
    const error = new ApiClientError('X', 'Message.', 409, { a: 'b' });
    expect({ ...error, name: error.name, message: error.message }).toEqual({
      name: 'ApiClientError',
      message: 'Message.',
      code: 'X',
      status: 409,
      fields: { a: 'b' },
    });
  });

  it('builds a path under /api/v1, skipping empty values', () => {
    expect(apiPath('jobs')).toBe('/api/v1/jobs');
    expect(apiPath('//jobs/1')).toBe('/api/v1/jobs/1');
    expect(apiPath('jobs', {})).toBe('/api/v1/jobs');
    expect(
      apiPath('jobs', { q: 'a b&c', page: 2, open: true, done: false, x: null, y: undefined, z: '' }),
    ).toBe('/api/v1/jobs?q=a+b%26c&page=2&open=1&done=0&z=');
  });
});
