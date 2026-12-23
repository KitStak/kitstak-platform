/**
 * The shared server environment (T-13). Each app's own `server/env.characterization.test.ts` pins
 * the bound result; these pin the options the apps differ by. Every value here is a dummy.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createServerEnv, envFields, postgresUrl, siblingAppUrls } from './server-env';

const schema = z.object({
  NODE_ENV: envFields.nodeEnv,
  DATABASE_URL: envFields.databaseUrl,
  BETTER_AUTH_SECRET: envFields.betterAuthSecret,
  BETTER_AUTH_URL: envFields.betterAuthUrl,
  NEXT_PUBLIC_APP_URL: envFields.appUrl,
  TRUSTED_ORIGINS: envFields.trustedOrigins,
  NEXT_PUBLIC_CRM_URL: envFields.siblingUrl('crm'),
  AUTH_COOKIE_DOMAIN: envFields.authCookieDomain('.example.test'),
  OWNER_URL: postgresUrl('OWNER_URL').optional(),
  DB_POOL_MAX: envFields.dbPoolMax(7),
});

const source: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:3999',
};

const realEnv = process.env;
afterEach(() => {
  process.env = realEnv;
});

describe('createServerEnv', () => {
  it('lists every refusal in schema order, with the names the caller gave', () => {
    const { loadEnv } = createServerEnv(schema);
    expect(() =>
      loadEnv({ ...source, OWNER_URL: 'http://x', AUTH_COOKIE_DOMAIN: 'x', BETTER_AUTH_SECRET: 'short' }),
    ).toThrow(
      'Invalid server environment configuration:\n' +
        '  - BETTER_AUTH_SECRET: BETTER_AUTH_SECRET must be at least 32 characters\n' +
        '  - AUTH_COOKIE_DOMAIN: AUTH_COOKIE_DOMAIN must be a bare cookie domain like .example.test (no scheme, no port)\n' +
        '  - OWNER_URL: OWNER_URL must be a postgres:// URL',
    );
    expect(loadEnv(source).DB_POOL_MAX).toBe(7);
  });

  it('prepare runs before validation', () => {
    const { loadEnv } = createServerEnv(schema, {
      prepare: (raw) => ({ ...raw, DATABASE_URL: raw.DATABASE_URL || raw.POSTGRES_URL }),
    });
    const loaded = loadEnv({ ...source, DATABASE_URL: undefined, POSTGRES_URL: 'postgres://other/db' });
    expect(loaded.DATABASE_URL).toBe('postgres://other/db');
  });

  it('reads process.env once, lazily, and the view cannot be written', () => {
    process.env = { ...source };
    const { env, isProduction, appUrl } = createServerEnv(schema);
    process.env = { ...source, BETTER_AUTH_URL: 'http://localhost:4000/' };
    expect(appUrl()).toBe('http://localhost:4000');
    process.env = { ...source, NODE_ENV: 'production' };
    expect(isProduction()).toBe(false);
    expect('DATABASE_URL' in env).toBe(true);
    expect(() => {
      (env as { DB_POOL_MAX: number }).DB_POOL_MAX = 1;
    }).toThrow('env is read-only');
  });

  it('the view lists its variables only when enumerable is set', () => {
    process.env = { ...source };
    expect(Object.keys(createServerEnv(schema).env)).toEqual([]);
    expect(Object.keys(createServerEnv(schema, { enumerable: true }).env)).toEqual([
      'NODE_ENV',
      'DATABASE_URL',
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
      'TRUSTED_ORIGINS',
      'NEXT_PUBLIC_CRM_URL',
      'DB_POOL_MAX',
    ]);
  });

  it('trusts siblings and local ports only when the app asks, and no local port in production', () => {
    const options = {
      siblingOrigins: (current: z.output<typeof schema>) => [current.NEXT_PUBLIC_CRM_URL],
      devPorts: [3999, 4000] as const,
    };
    const values = {
      ...source,
      NEXT_PUBLIC_CRM_URL: 'https://crm.example.test/x',
      TRUSTED_ORIGINS: 'https://a.example.test',
    };
    process.env = { ...values };
    expect(createServerEnv(schema).trustedOrigins()).toEqual([
      'http://localhost:3999',
      'https://a.example.test',
    ]);
    expect(createServerEnv(schema, options).trustedOrigins()).toEqual([
      'http://localhost:3999',
      'https://crm.example.test',
      'https://a.example.test',
      'http://127.0.0.1:3999',
      'http://localhost:4000',
      'http://127.0.0.1:4000',
    ]);
    process.env = { ...values, NODE_ENV: 'production' };
    expect(createServerEnv(schema, options).trustedOrigins()).toEqual([
      'http://localhost:3999',
      'https://crm.example.test',
      'https://a.example.test',
    ]);
  });
});

describe('siblingAppUrls', () => {
  const urls = {
    portal: 'http://localhost:3300',
    crm: 'https://crm.example.test/',
    wms: '',
    projects: 'https://projects.example.test',
    pulse: 'https://pulse.example.test',
    ledger: 'https://ledger.example.test',
    crew: 'https://own.example.test',
  };

  it('keeps the key order and the own address, and never links production to a local host', () => {
    const resolved = siblingAppUrls('crew', urls, {
      source: { NODE_ENV: 'production', VERCEL_ENV: 'production' },
    });
    expect(Object.entries(resolved)).toEqual([
      ['portal', 'https://kitstak.app'],
      ['crm', 'https://crm.example.test'],
      ['wms', 'https://wms.kitstak.app'],
      ['projects', 'https://projects.example.test'],
      ['pulse', 'https://pulse.example.test'],
      ['ledger', 'https://ledger.example.test'],
      ['crew', 'https://own.example.test'],
    ]);
  });

  it('with handoffFrom, a preview links to previews of the same branch; without it, to the configured hosts', () => {
    const preview = {
      NODE_ENV: 'production',
      VERCEL_ENV: 'preview',
      VERCEL_BRANCH_URL: 'projects-git-some-branch-kitstakllc.vercel.app',
    } as NodeJS.ProcessEnv;
    const handed = siblingAppUrls('projects', urls, { handoffFrom: 'projects', source: preview });
    expect(handed.crm).toBe('https://crm-git-some-branch-kitstakllc.vercel.app');
    expect(handed.projects).toBe('https://projects.example.test');
    expect(siblingAppUrls('projects', urls, { source: preview }).crm).toBe('https://crm.example.test');
  });
});
