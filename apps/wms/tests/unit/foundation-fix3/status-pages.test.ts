/** F-191: the proxy sends a 403 or 404 document to a page built with that status. */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { orderExists } = vi.hoisted(() => ({ orderExists: vi.fn(async () => false) }));
vi.mock('@/server/http/order-exists', () => ({ orderExists }));
vi.mock('@/server/http/landing-gate', () => ({ landingRedirectFor: async () => null }));
vi.mock('@/server/http/front-door', () => ({
  frontDoorRedirectFor: async () => null,
  isFrontDoorPath: () => false,
}));
vi.mock('@kitstak/auth/session-cookie', () => ({
  hasKitstakSessionCookie: (r: NextRequest) => r.cookies.has('session'),
}));

import { proxy } from '@/proxy';

const ask = (path: string, headers: Record<string, string> = { cookie: 'session=1' }) =>
  proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
const rewrite = (res: Response) => res.headers.get('x-middleware-rewrite');

describe('status pages', () => {
  beforeEach(() => orderExists.mockResolvedValue(false));

  it('rewrites a missing order to the page built with a 404', async () => {
    expect(rewrite(await ask('/orders/nope'))).toBe('http://localhost:3000/record-not-found');
  });

  it('rewrites /forbidden to the page built with a 403 and keeps ?from=', async () => {
    expect(rewrite(await ask('/forbidden?from=/settings/users'))).toBe(
      'http://localhost:3000/access-denied?from=/settings/users',
    );
  });

  it('leaves an order that exists, and moves inside the app, alone', async () => {
    expect(rewrite(await ask('/orders/nope', { cookie: 'session=1', rsc: '1' }))).toBeNull();
    orderExists.mockResolvedValue(true);
    expect(rewrite(await ask('/orders/SO010840'))).toBeNull();
  });

  it('still asks a signed out visitor to sign in first', async () => {
    const res = await ask('/orders/nope', {});
    expect(rewrite(res)).toBeNull();
    expect(res.headers.get('location')).toContain('/login?next=');
  });
});
