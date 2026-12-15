import { it, expect, vi } from 'vitest';
import * as routes from '@/app/api/auth/[...all]/route';
vi.mock('@/server/auth', async () => {
  const { betterAuth } = await import('better-auth');
  const auth = betterAuth({
    baseURL: 'https://qa.invalid',
    secret: 'local-unit-only-no-credentials-9c280c69303bd63b',
  });
  return { auth };
});
it('GET does not disclose a session to an anonymous caller', async () => {
  const r = await routes.GET(new Request('https://qa.invalid/api/auth/get-session'));
  expect(r.status).toBe(200);
  expect(await r.json()).toBeNull();
});
it.each(['POST', 'PATCH', 'PUT', 'DELETE'] as const)(
  '%s rejects anonymous profile writes',
  async (method) => {
    const r = await routes[method](
      new Request('https://qa.invalid/api/auth/update-user', {
        method,
        headers: { origin: 'https://qa.invalid', 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Synthetic' }),
      }),
    );
    expect(method === 'POST' ? [401] : [404, 405]).toContain(r.status);
  },
);
