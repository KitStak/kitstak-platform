/**
 * Pins what CRM hands to the shared Better Auth factory (T-13). The instance is built on first
 * use, once per process, and never while the module is imported: a build has no secrets.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAuth: vi.fn(),
  billingOrganizationOptions: vi.fn(),
  trustedOrigins: vi.fn(),
  isProduction: vi.fn(),
  portalUrl: vi.fn(),
  allowAll: () => false,
  db: { handle: 'db' },
  values: {} as Record<string, string | undefined>,
  envReads: [] as string[],
}));

vi.mock('@kitstak/auth', async (original) => ({
  ...(await original<typeof import('@kitstak/auth')>()),
  createAuth: mocks.createAuth,
}));
vi.mock('@kitstak/billing/server', () => ({ billingOrganizationOptions: mocks.billingOrganizationOptions }));
vi.mock('@/server/db', () => ({ db: mocks.db }));
vi.mock('@/server/entitlements', () => ({ entitlementsAllowAll: mocks.allowAll }));
vi.mock('@/server/env', () => ({
  env: new Proxy(
    {},
    {
      get(_target, key: string) {
        mocks.envReads.push(key);
        return mocks.values[key];
      },
    },
  ),
  trustedOrigins: mocks.trustedOrigins,
  isProduction: mocks.isProduction,
}));
vi.mock('./invite-origin', () => ({ inviteOrigin: mocks.portalUrl }));

const organization = { marker: 'billing organization options' };
const instance = { handler: 'the handler', api: { marker: 'api' } };
const origins = ['https://portal.test', 'https://crm.test'];

async function load(values: Record<string, string | undefined> = {}) {
  vi.resetModules();
  mocks.values = {
    BETTER_AUTH_SECRET: 'secret-of-32-characters-or-more!!',
    BETTER_AUTH_URL: 'https://crm.test',
    ...values,
  };
  // The module, not the handle: awaiting the handle would ask it for `then` and build it.
  return import('./auth');
}

function options(): Record<string, unknown> {
  return mocks.createAuth.mock.calls[0]![0] as Record<string, unknown>;
}

beforeEach(() => {
  mocks.envReads.length = 0;
  mocks.createAuth.mockReset().mockReturnValue(instance);
  mocks.billingOrganizationOptions.mockReset().mockReturnValue(organization);
  mocks.trustedOrigins.mockReset().mockReturnValue(origins);
  mocks.isProduction.mockReset().mockReturnValue(true);
  mocks.portalUrl.mockReset().mockReturnValue('https://portal.test');
});

describe('CRM auth instance', () => {
  it('builds nothing and reads no environment at import time', async () => {
    const loaded = await load();
    expect(loaded.auth).toBeDefined();
    expect(mocks.createAuth).not.toHaveBeenCalled();
    expect(mocks.billingOrganizationOptions).not.toHaveBeenCalled();
    expect(mocks.trustedOrigins).not.toHaveBeenCalled();
    expect(mocks.portalUrl).not.toHaveBeenCalled();
    expect(mocks.envReads).toEqual([]);
  });

  it('hands createAuth exactly these options on first use', async () => {
    const { auth } = await load();
    expect(auth.handler).toBe(instance.handler);
    expect(mocks.createAuth).toHaveBeenCalledTimes(1);
    expect(options()).toEqual({
      auditSource: 'crm',
      db: mocks.db,
      schema: await import('@/server/db/schema'),
      secret: 'secret-of-32-characters-or-more!!',
      baseURL: 'https://crm.test',
      trustedOrigins: origins,
      useSecureCookies: true,
      organization,
    });
    expect(options().schema).toBe(await import('@/server/db/schema'));
    expect(options().db).toBe(mocks.db);
    expect(options().organization).toBe(organization);
    expect(Object.keys(options())).not.toContain('cookieDomain');
    expect(Object.keys(options())).not.toContain('ipAddress');
    // CRM keeps sign up open for invites and onboarding.
    expect(Object.keys(options())).not.toContain('disableSignUp');
    expect(mocks.billingOrganizationOptions.mock.calls).toEqual([
      [
        {
          db: mocks.db,
          portalUrl: 'https://portal.test',
          allowAll: mocks.allowAll,
          inviteSecret: 'secret-of-32-characters-or-more!!',
        },
      ],
    ]);
    expect(mocks.billingOrganizationOptions.mock.calls[0]![0].db).toBe(mocks.db);
  });

  it('builds once per process and answers through the instance', async () => {
    const { auth } = await load();
    expect(auth.api).toBe(instance.api);
    expect('handler' in auth).toBe(true);
    expect('missing' in auth).toBe(false);
    expect(auth.handler).toBe(instance.handler);
    expect(mocks.createAuth).toHaveBeenCalledTimes(1);
    expect(mocks.billingOrganizationOptions).toHaveBeenCalledTimes(1);
  });

  it('follows isProduction for secure cookies', async () => {
    mocks.isProduction.mockReturnValue(false);
    void (await load()).auth.handler;
    expect(options().useSecureCookies).toBe(false);
  });

  it('passes the cookie domain only when one is set', async () => {
    void (await load({ AUTH_COOKIE_DOMAIN: '.kitstak.test' })).auth.handler;
    expect(options().cookieDomain).toBe('.kitstak.test');
    mocks.createAuth.mockClear();
    void (await load({ AUTH_COOKIE_DOMAIN: '' })).auth.handler;
    expect(Object.keys(options())).not.toContain('cookieDomain');
  });

  it.each([
    ['1', { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] }],
    ['true', { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] }],
    ['10.0.0.0/8, 173.245.48.0/20', { trustedProxies: ['10.0.0.0/8', '173.245.48.0/20'] }],
  ])('derives the client IP rule from TRUST_PROXY=%s', async (value, expected) => {
    void (await load({ TRUST_PROXY: value })).auth.handler;
    expect(options().ipAddress).toEqual(expected);
  });

  it.each(['0', 'false', ''])('leaves the client IP rule out for TRUST_PROXY=%j', async (value) => {
    void (await load({ TRUST_PROXY: value })).auth.handler;
    expect(Object.keys(options())).not.toContain('ipAddress');
  });
});
