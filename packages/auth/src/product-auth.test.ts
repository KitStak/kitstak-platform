import { expect, it, vi } from 'vitest';
import { productAuth } from './product-auth';
import { planGate } from './request-guards';

const create = vi.hoisted(() => vi.fn((options: unknown) => ({ options, api: {} })));
vi.mock('./create-auth', () => ({
  createAuth: create,
  ipAddressFromTrustProxy: (value?: string) => (value ? { proxy: value } : undefined),
}));

it('constructs one independent server per app on demand and disables registration', () => {
  const load = vi.fn(() => ({
    db: {} as never,
    schema: {},
    trustedOrigins: ['https://portal.example'],
    useSecureCookies: true,
    env: {
      BETTER_AUTH_SECRET: 'fixture',
      BETTER_AUTH_URL: 'https://app.example',
      TRUST_PROXY: '1',
      AUTH_COOKIE_DOMAIN: '.example',
    },
  }));
  const a = productAuth(load),
    b = productAuth(load);
  expect(load).not.toHaveBeenCalled();
  expect('api' in a).toBe(true);
  expect(a.api).toBe(a.api);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      disableSignUp: true,
      cookieDomain: '.example',
      ipAddress: { proxy: '1' },
      useSecureCookies: true,
      trustedOrigins: ['https://portal.example'],
      baseURL: 'https://app.example',
    }),
  );
  expect(b.api).not.toBe(a.api);
  expect(load).toHaveBeenCalledTimes(2);
});

it('rechecks the plan on each request and denies unknown access', async () => {
  const resolve = vi
    .fn()
    .mockResolvedValueOnce('full')
    .mockResolvedValueOnce('read_only')
    .mockResolvedValueOnce('read_only')
    .mockResolvedValueOnce('locked')
    .mockResolvedValueOnce(undefined);
  const { assertPlanAllows } = planGate('Crew', resolve, (code) => new Error(code));
  await assertPlanAllows('a', { write: true });
  await assertPlanAllows('a', { write: false });
  await expect(assertPlanAllows('a', { write: true })).rejects.toThrow('plan.read_only');
  await expect(assertPlanAllows('a', { write: false })).rejects.toThrow('NOT_ENTITLED');
  await expect(assertPlanAllows('b', { write: true })).rejects.toThrow('NOT_ENTITLED');
  expect(resolve).toHaveBeenLastCalledWith('b');
});
