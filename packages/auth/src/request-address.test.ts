import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAddress } from './request-address';

const request = vi.hoisted(() => ({ headers: null as Headers | null, error: null as Error | null }));
vi.mock('next/headers', () => ({
  headers: async () => {
    if (request.error) throw request.error;
    if (!request.headers) throw new Error('`headers` was called outside a request scope.');
    return request.headers;
  },
}));

beforeEach(() => {
  request.headers = null;
  request.error = null;
});

describe('requestAddress', () => {
  it('is the address the proxy saw', async () => {
    request.headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' });
    expect(await requestAddress()).toBe('198.51.100.7');
  });

  it('is null outside a request', async () => {
    expect(await requestAddress()).toBeNull();
  });

  it('passes on what Next.js throws to leave a static render', async () => {
    request.error = Object.assign(new Error('Dynamic server usage'), { digest: 'DYNAMIC_SERVER_USAGE' });
    await expect(requestAddress()).rejects.toBe(request.error);
  });
});
