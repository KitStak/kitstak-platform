/**
 * Characterization of the Projects server environment (T-13). These pin what `server/env.ts` does
 * today: the parsed result for a full environment, every default, every refusal with its exact
 * message, and the helpers built on the parsed values. Every value here is a dummy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from './env';

const required: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:3400',
};

const full: NodeJS.ProcessEnv = {
  ...required,
  NEXT_PUBLIC_APP_URL: 'https://projects.example.test/',
  TRUSTED_ORIGINS: ' https://a.example.test/path , ,https://b.example.test',
  AUTH_COOKIE_DOMAIN: '.example.test',
  TRUST_PROXY: '1',
  NEXT_PUBLIC_PORTAL_URL: 'https://portal.example.test',
  NEXT_PUBLIC_CRM_URL: 'https://crm.example.test',
  NEXT_PUBLIC_WMS_URL: 'https://wms.example.test',
  NEXT_PUBLIC_PULSE_URL: 'https://pulse.example.test',
  NEXT_PUBLIC_CREW_URL: 'https://crew.example.test',
  NEXT_PUBLIC_LEDGER_URL: 'https://ledger.example.test',
  WMS_PLATFORM_ORG_SLUG: 'acme',
  BLOB_READ_WRITE_TOKEN: 'dummy-blob-token',
  CRON_SECRET: 'dummy-cron-secret-0001',
  DB_POOL_MAX: '12',
};

function refusal(change: Record<string, string | undefined>): string {
  try {
    loadEnv({ ...required, ...change } as NodeJS.ProcessEnv);
  } catch (error) {
    return (error as Error).message;
  }
  return 'accepted';
}

/** Shortens the local ports: `http://localhost|127.0.0.1:3801..3820` is both hosts on every port of the run, in order. */
function collapsePorts(origins: readonly string[]): string[] {
  const out: string[] = [];
  let first = 0;
  let last = 0;
  const flush = () => {
    if (first) out.push(`http://localhost|127.0.0.1:${first}..${last}`);
    first = 0;
  };
  for (let index = 0; index < origins.length; index += 1) {
    const port = Number(/^http:\/\/localhost:(\d+)$/.exec(origins[index]!)?.[1] ?? 0);
    if (port && origins[index + 1] === `http://127.0.0.1:${port}` && (!first || port === last + 1)) {
      first ||= port;
      last = port;
      index += 1;
    } else {
      flush();
      out.push(origins[index]!);
    }
  }
  flush();
  return out;
}

/** One line, in the order the keys come back. */
function flat(value: string | object): string {
  if (typeof value === 'string') return value;
  return Object.entries(value as Record<string, string>)
    .map(([key, entry]) => `${key}=${entry}`)
    .join(' ');
}

const realEnv = process.env;

/** A fresh copy of the module reading exactly `source` as `process.env`. */
async function helpers(source: NodeJS.ProcessEnv) {
  vi.resetModules();
  process.env = { ...source };
  const mod = await import('./env');
  const view = mod.env as unknown as Record<string, unknown>;
  let write = 'accepted';
  try {
    view.NODE_ENV = 'production';
  } catch (error) {
    write = (error as Error).message;
  }
  return {
    isProduction: mod.isProduction(),
    appUrl: flat(mod.appUrl()),
    appUrls: flat(mod.appUrls()),
    crewUrl: flat(mod.crewUrl()),
    ledgerUrl: flat(mod.ledgerUrl()),
    trustedOrigins: collapsePorts(mod.trustedOrigins()).join(' '),
    view: `read ${String(view.BETTER_AUTH_URL)}, has ${'BETTER_AUTH_URL' in view}/${'NOT_A_VARIABLE' in view}, keys ${Object.keys(view).length}, write: ${write}`,
  };
}

afterEach(() => {
  process.env = realEnv;
});

describe('Projects env: parsed result', () => {
  it('a full environment', () => {
    expect(loadEnv(full)).toMatchInlineSnapshot(`
      {
        "AUTH_COOKIE_DOMAIN": ".example.test",
        "BETTER_AUTH_SECRET": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        "BETTER_AUTH_URL": "http://localhost:3400",
        "BLOB_READ_WRITE_TOKEN": "dummy-blob-token",
        "CRON_SECRET": "dummy-cron-secret-0001",
        "DATABASE_URL": "postgres://u:p@localhost:5544/db",
        "DB_POOL_MAX": 12,
        "NEXT_PUBLIC_APP_URL": "https://projects.example.test/",
        "NEXT_PUBLIC_CREW_URL": "https://crew.example.test",
        "NEXT_PUBLIC_CRM_URL": "https://crm.example.test",
        "NEXT_PUBLIC_LEDGER_URL": "https://ledger.example.test",
        "NEXT_PUBLIC_PORTAL_URL": "https://portal.example.test",
        "NEXT_PUBLIC_PULSE_URL": "https://pulse.example.test",
        "NEXT_PUBLIC_WMS_URL": "https://wms.example.test",
        "NODE_ENV": "test",
        "TRUSTED_ORIGINS": [
          "https://a.example.test/path",
          "https://b.example.test",
        ],
        "TRUST_PROXY": "1",
        "WMS_PLATFORM_ORG_SLUG": "acme",
      }
    `);
  });

  it('keeps the variables in schema order', () => {
    expect(Object.keys(loadEnv(full)).join(' ')).toMatchInlineSnapshot(
      `"NODE_ENV DATABASE_URL BETTER_AUTH_SECRET BETTER_AUTH_URL NEXT_PUBLIC_APP_URL TRUSTED_ORIGINS NEXT_PUBLIC_PORTAL_URL NEXT_PUBLIC_CRM_URL NEXT_PUBLIC_WMS_URL NEXT_PUBLIC_PULSE_URL NEXT_PUBLIC_CREW_URL NEXT_PUBLIC_LEDGER_URL AUTH_COOKIE_DOMAIN TRUST_PROXY WMS_PLATFORM_ORG_SLUG BLOB_READ_WRITE_TOKEN CRON_SECRET DB_POOL_MAX"`,
    );
  });

  it('only the required variables: every default', () => {
    expect(loadEnv(required)).toMatchInlineSnapshot(`
      {
        "BETTER_AUTH_SECRET": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        "BETTER_AUTH_URL": "http://localhost:3400",
        "DATABASE_URL": "postgres://u:p@localhost:5544/db",
        "DB_POOL_MAX": 5,
        "NEXT_PUBLIC_CREW_URL": "http://localhost:3800",
        "NEXT_PUBLIC_CRM_URL": "http://localhost:3100",
        "NEXT_PUBLIC_LEDGER_URL": "http://localhost:3700",
        "NEXT_PUBLIC_PORTAL_URL": "http://localhost:3300",
        "NEXT_PUBLIC_PULSE_URL": "http://localhost:3500",
        "NEXT_PUBLIC_WMS_URL": "http://localhost:3000",
        "NODE_ENV": "test",
        "TRUSTED_ORIGINS": [],
        "WMS_PLATFORM_ORG_SLUG": "kitstak",
      }
    `);
  });

  it('does not read process.env when a source is given', () => {
    expect(loadEnv({ ...required, DB_POOL_MAX: '7' }).DB_POOL_MAX).toBe(7);
  });
});

describe('Projects env: refusals', () => {
  it('each refusal, with its exact message', () => {
    expect({
      'DATABASE_URL missing': refusal({ DATABASE_URL: undefined }),
      'DATABASE_URL empty': refusal({ DATABASE_URL: '' }),
      'DATABASE_URL not postgres': refusal({ DATABASE_URL: 'mysql://u:p@localhost/db' }),
      'BETTER_AUTH_SECRET missing': refusal({ BETTER_AUTH_SECRET: undefined }),
      'BETTER_AUTH_SECRET short': refusal({ BETTER_AUTH_SECRET: 'short' }),
      'BETTER_AUTH_URL missing': refusal({ BETTER_AUTH_URL: undefined }),
      'BETTER_AUTH_URL relative': refusal({ BETTER_AUTH_URL: '/login' }),
      'NEXT_PUBLIC_APP_URL not a URL': refusal({ NEXT_PUBLIC_APP_URL: 'app' }),
      'AUTH_COOKIE_DOMAIN with a scheme': refusal({ AUTH_COOKIE_DOMAIN: 'https://kitstak.app' }),
      'NODE_ENV unknown': refusal({ NODE_ENV: 'staging' }),
      'DB_POOL_MAX zero': refusal({ DB_POOL_MAX: '0' }),
      'DB_POOL_MAX not a number': refusal({ DB_POOL_MAX: 'many' }),
      'DB_POOL_MAX above the limit': refusal({ DB_POOL_MAX: '201' }),
      'WMS_PLATFORM_ORG_SLUG empty': refusal({ WMS_PLATFORM_ORG_SLUG: '' }),
      'BLOB_READ_WRITE_TOKEN empty': refusal({ BLOB_READ_WRITE_TOKEN: '' }),
      'CRON_SECRET short': refusal({ CRON_SECRET: 'short' }),
      'sibling URL not a URL': refusal({ NEXT_PUBLIC_PORTAL_URL: 'portal' }),
      'several at once, in schema order': refusal({
        DB_POOL_MAX: '0',
        AUTH_COOKIE_DOMAIN: 'kitstak',
        BETTER_AUTH_URL: 'x',
        BETTER_AUTH_SECRET: 'short',
        DATABASE_URL: 'mysql://x',
        NODE_ENV: 'staging',
      }),
    }).toMatchInlineSnapshot(`
      {
        "AUTH_COOKIE_DOMAIN with a scheme": "Invalid server environment configuration:
        - AUTH_COOKIE_DOMAIN: AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.app (no scheme, no port)",
        "BETTER_AUTH_SECRET missing": "Invalid server environment configuration:
        - BETTER_AUTH_SECRET: Invalid input: expected string, received undefined",
        "BETTER_AUTH_SECRET short": "Invalid server environment configuration:
        - BETTER_AUTH_SECRET: BETTER_AUTH_SECRET must be at least 32 characters",
        "BETTER_AUTH_URL missing": "Invalid server environment configuration:
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL",
        "BETTER_AUTH_URL relative": "Invalid server environment configuration:
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL",
        "BLOB_READ_WRITE_TOKEN empty": "Invalid server environment configuration:
        - BLOB_READ_WRITE_TOKEN: Too small: expected string to have >=1 characters",
        "CRON_SECRET short": "Invalid server environment configuration:
        - CRON_SECRET: Too small: expected string to have >=16 characters",
        "DATABASE_URL empty": "Invalid server environment configuration:
        - DATABASE_URL: DATABASE_URL is required
        - DATABASE_URL: DATABASE_URL must be a postgres:// URL",
        "DATABASE_URL missing": "Invalid server environment configuration:
        - DATABASE_URL: Invalid input: expected string, received undefined",
        "DATABASE_URL not postgres": "Invalid server environment configuration:
        - DATABASE_URL: DATABASE_URL must be a postgres:// URL",
        "DB_POOL_MAX above the limit": "Invalid server environment configuration:
        - DB_POOL_MAX: Too big: expected number to be <=200",
        "DB_POOL_MAX not a number": "Invalid server environment configuration:
        - DB_POOL_MAX: Invalid input: expected number, received NaN",
        "DB_POOL_MAX zero": "Invalid server environment configuration:
        - DB_POOL_MAX: Too small: expected number to be >=1",
        "NEXT_PUBLIC_APP_URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_APP_URL: Invalid URL",
        "NODE_ENV unknown": "Invalid server environment configuration:
        - NODE_ENV: Invalid option: expected one of "development"|"test"|"production"",
        "WMS_PLATFORM_ORG_SLUG empty": "Invalid server environment configuration:
        - WMS_PLATFORM_ORG_SLUG: Too small: expected string to have >=1 characters",
        "several at once, in schema order": "Invalid server environment configuration:
        - NODE_ENV: Invalid option: expected one of "development"|"test"|"production"
        - DATABASE_URL: DATABASE_URL must be a postgres:// URL
        - BETTER_AUTH_SECRET: BETTER_AUTH_SECRET must be at least 32 characters
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL
        - AUTH_COOKIE_DOMAIN: AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.app (no scheme, no port)
        - DB_POOL_MAX: Too small: expected number to be >=1",
        "sibling URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_PORTAL_URL: Invalid URL",
      }
    `);
  });

  it('an empty environment lists every missing variable', () => {
    expect(
      refusal({
        NODE_ENV: undefined,
        DATABASE_URL: undefined,
        BETTER_AUTH_SECRET: undefined,
        BETTER_AUTH_URL: undefined,
      }),
    ).toMatchInlineSnapshot(`
      "Invalid server environment configuration:
        - DATABASE_URL: Invalid input: expected string, received undefined
        - BETTER_AUTH_SECRET: Invalid input: expected string, received undefined
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL"
    `);
  });
});

describe('Projects env: helpers', () => {
  it('outside production', async () => {
    expect(await helpers(full)).toMatchInlineSnapshot(`
      {
        "appUrl": "https://projects.example.test",
        "appUrls": "portal=https://portal.example.test crm=https://crm.example.test wms=https://wms.example.test projects=https://projects.example.test pulse=https://pulse.example.test crew=https://crew.example.test ledger=https://ledger.example.test",
        "crewUrl": "https://crew.example.test",
        "isProduction": false,
        "ledgerUrl": "https://ledger.example.test",
        "trustedOrigins": "http://localhost:3400 https://projects.example.test https://portal.example.test https://crm.example.test https://wms.example.test https://pulse.example.test https://crew.example.test https://ledger.example.test https://a.example.test https://b.example.test http://127.0.0.1:3400 http://localhost|127.0.0.1:3401..3440",
        "view": "read http://localhost:3400, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('in production', async () => {
    expect(await helpers({ ...full, NODE_ENV: 'production' })).toMatchInlineSnapshot(`
      {
        "appUrl": "https://projects.example.test",
        "appUrls": "portal=https://portal.example.test crm=https://crm.example.test wms=https://wms.example.test projects=https://projects.example.test pulse=https://pulse.example.test crew=https://crew.example.test ledger=https://ledger.example.test",
        "crewUrl": "https://crew.example.test",
        "isProduction": true,
        "ledgerUrl": "https://ledger.example.test",
        "trustedOrigins": "http://localhost:3400 https://projects.example.test https://portal.example.test https://crm.example.test https://wms.example.test https://pulse.example.test https://crew.example.test https://ledger.example.test https://a.example.test https://b.example.test",
        "view": "read http://localhost:3400, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('in production with only the required variables: the production sibling addresses', async () => {
    expect(
      await helpers({
        ...required,
        NODE_ENV: 'production',
        BETTER_AUTH_URL: 'https://projects.example.test',
      }),
    ).toMatchInlineSnapshot(`
      {
        "appUrl": "https://projects.example.test",
        "appUrls": "portal=https://kitstak.app crm=https://crm.kitstak.app wms=https://wms.kitstak.app projects=https://projects.example.test pulse=https://pulse.kitstak.app crew=https://crew.kitstak.app ledger=https://ledger.kitstak.app",
        "crewUrl": "https://crew.kitstak.app",
        "isProduction": true,
        "ledgerUrl": "https://ledger.kitstak.app",
        "trustedOrigins": "https://projects.example.test https://kitstak.app https://crm.kitstak.app https://wms.kitstak.app https://pulse.kitstak.app https://crew.kitstak.app https://ledger.kitstak.app",
        "view": "read https://projects.example.test, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('on a Vercel preview: sibling links stay on previews of the same branch', async () => {
    expect(
      await helpers({
        ...full,
        NODE_ENV: 'production',
        VERCEL: '1',
        VERCEL_ENV: 'preview',
        VERCEL_URL: 'projects-a1b2c3d4e-kitstakllc.vercel.app',
        VERCEL_BRANCH_URL: 'projects-git-some-branch-kitstakllc.vercel.app',
      }),
    ).toMatchInlineSnapshot(`
      {
        "appUrl": "https://projects-git-some-branch-kitstakllc.vercel.app",
        "appUrls": "portal=https://portal-git-some-branch-kitstakllc.vercel.app crm=https://crm-git-some-branch-kitstakllc.vercel.app wms=https://wms-git-some-branch-kitstakllc.vercel.app projects=https://projects-git-some-branch-kitstakllc.vercel.app pulse=https://pulse-git-some-branch-kitstakllc.vercel.app crew=https://crew-git-some-branch-kitstakllc.vercel.app ledger=https://ledger-git-some-branch-kitstakllc.vercel.app",
        "crewUrl": "https://crew.example.test",
        "isProduction": true,
        "ledgerUrl": "https://ledger.example.test",
        "trustedOrigins": "https://projects-git-some-branch-kitstakllc.vercel.app https://portal.example.test https://crm.example.test https://wms.example.test https://pulse.example.test https://crew.example.test https://ledger.example.test https://a.example.test https://b.example.test https://projects-a1b2c3d4e-kitstakllc.vercel.app",
        "view": "read https://projects-git-some-branch-kitstakllc.vercel.app, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('refuses a TRUSTED_ORIGINS entry that is not a URL', async () => {
    vi.resetModules();
    process.env = { ...required, TRUSTED_ORIGINS: 'https://a.example.test,not a url' };
    const mod = await import('./env');
    expect(() => mod.trustedOrigins()).toThrowErrorMatchingInlineSnapshot(
      `[Error: TRUSTED_ORIGINS contains an invalid URL: not a url]`,
    );
  });
});
