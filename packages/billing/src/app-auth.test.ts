import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createAuth: vi.fn(), billingOrganizationOptions: vi.fn() }));

vi.mock('@kitstak/auth', async (original) => ({
  ...(await original<typeof import('@kitstak/auth')>()),
  createAuth: mocks.createAuth,
}));
vi.mock('./server', () => ({ billingOrganizationOptions: mocks.billingOrganizationOptions }));

import { createAppAuth, type AppAuthOptions, type AppAuthSettings } from './app-auth';

const db = { handle: 'db' } as unknown as AppAuthOptions['db'];
const schema = { user: {} };
const allowAll = () => false;
const organization = { marker: 'organization' };
const base: AppAuthSettings = {
  secret: 'secret',
  baseURL: 'https://app.test',
  trustedOrigins: ['https://app.test'],
  useSecureCookies: true,
  cookieDomain: undefined,
  trustProxy: undefined,
  portalUrl: 'https://portal.test',
};

function bind(settings: Partial<AppAuthSettings> = {}, disableSignUp = true) {
  const read = vi.fn(() => ({ ...base, ...settings }));
  const auth = createAppAuth({ auditSource: 'crew', db, schema, disableSignUp, allowAll, settings: read });
  return { auth, read };
}

beforeEach(() => {
  mocks.createAuth.mockReset().mockReturnValue({ handler: 'handler' });
  mocks.billingOrganizationOptions.mockReset().mockReturnValue(organization);
});

it('builds nothing until the handle is used, then builds once', () => {
  const { auth, read } = bind();
  expect(read).not.toHaveBeenCalled();
  expect(mocks.createAuth).not.toHaveBeenCalled();
  expect(auth.handler).toBe('handler');
  expect('handler' in auth).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  expect(mocks.createAuth).toHaveBeenCalledTimes(1);
});

it('passes only what the app named', () => {
  void bind().auth.handler;
  expect(mocks.createAuth.mock.calls[0]![0]).toEqual({
    auditSource: 'crew',
    db,
    schema,
    secret: 'secret',
    baseURL: 'https://app.test',
    trustedOrigins: ['https://app.test'],
    useSecureCookies: true,
    disableSignUp: true,
    organization,
  });
  expect(mocks.billingOrganizationOptions.mock.calls[0]![0]).toEqual({
    db,
    portalUrl: 'https://portal.test',
    allowAll,
    inviteSecret: 'secret',
  });
});

it('adds the cookie domain and the client IP rule when set, and leaves sign up open when told to', () => {
  void bind({ cookieDomain: '.kitstak.test', trustProxy: '1' }, false).auth.handler;
  const options = mocks.createAuth.mock.calls[0]![0] as Record<string, unknown>;
  expect(options.cookieDomain).toBe('.kitstak.test');
  expect(options.ipAddress).toEqual({ ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] });
  expect(Object.keys(options)).not.toContain('disableSignUp');
});
