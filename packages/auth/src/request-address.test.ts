import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestAddress } from './request-address';

const request = vi.hoisted(() => ({ headers: null as Headers | null }));
vi.mock('next/headers', () => ({
  headers: async () => {
    if (!request.headers) throw new Error('`headers` was called outside a request scope.');
    return request.headers;
  },
}));

beforeEach(() => {
  request.headers = null;
});

describe('requestAddress', () => {
  it('is the address the proxy saw', async () => {
    request.headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' });
    expect(await requestAddress()).toBe('198.51.100.7');
  });

  it('is null outside a request', async () => {
    expect(await requestAddress()).toBeNull();
  });
});
