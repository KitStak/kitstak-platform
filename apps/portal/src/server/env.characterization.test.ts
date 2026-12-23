/**
 * Characterization of the Portal server environment (T-13). These pin what `server/env.ts` does
 * today: the parsed result for a full environment, every default, every refusal with its exact
 * message, and the helpers built on the parsed values. Every value here is a dummy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from './env';

const required: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://u:p@localhost:5544/db',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:3300',
};

const full: NodeJS.ProcessEnv = {
  ...required,
  NEXT_PUBLIC_APP_URL: 'https://portal.example.test/',
  TRUSTED_ORIGINS: ' https://a.example.test/path , ,https://b.example.test',
  AUTH_COOKIE_DOMAIN: '.example.test',
  TRUST_PROXY: '1',
  NEXT_PUBLIC_CRM_URL: 'https://crm.example.test',
  NEXT_PUBLIC_WMS_URL: 'https://wms.example.test',
  NEXT_PUBLIC_PROJECTS_URL: 'https://projects.example.test',
  NEXT_PUBLIC_PULSE_URL: 'https://pulse.example.test',
  NEXT_PUBLIC_CREW_URL: 'https://crew.example.test',
  NEXT_PUBLIC_LEDGER_URL: 'https://ledger.example.test',
  WMS_PLATFORM_ORG_SLUG: 'acme',
  DB_POOL_MAX: '12',
  STRIPE_SECRET_KEY: 'dummy-stripe-key',
  STRIPE_WEBHOOK_SECRET: 'dummy-stripe-webhook-secret',
  STRIPE_PORTAL_CONFIGURATION_ID: 'dummy-bpc',
  STRIPE_AUTOMATIC_TAX: '1',
  BILLING_TEST_WEBHOOK_SECRET: 'dummy-test-webhook-secret',
  CRON_SECRET: '  dummy-cron  ',
  EMAIL_PROVIDER: 'outbox',
  RESEND_API_KEY: 'dummy-resend-key',
  EMAIL_FROM: 'KitStak <billing@example.test>',
  EMAIL_REPLY_TO: 'reply@example.test',
  GOOGLE_CLIENT_ID: 'dummy-google-id',
  GOOGLE_CLIENT_SECRET: 'dummy-google-secret',
  MICROSOFT_CLIENT_ID: 'dummy-ms-id',
  MICROSOFT_CLIENT_SECRET: 'dummy-ms-secret',
  MICROSOFT_TENANT_ID: 'dummy-tenant',
  BILLING_SELLER_NAME: 'Example Seller',
  BILLING_SELLER_ADDRESS: '1 Example St|Example City',
  BILLING_SELLER_TAX_ID: '   ',
  BILLING_SUPPORT_EMAIL: 'help@example.test',
  BILLING_SUPPORT_REPLY_TIME: '',
  NEXT_PUBLIC_SITE_URL: 'https://site.example.test/',
  NEXT_PUBLIC_TERMS_URL: 'https://site.example.test/legal/terms',
  NEXT_PUBLIC_PRIVACY_URL: 'https://site.example.test/legal/privacy',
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
    legalUrls: flat(mod.legalUrls()),
    trustedOrigins: collapsePorts(mod.trustedOrigins()).join(' '),
    view: `read ${String(view.BETTER_AUTH_URL)}, has ${'BETTER_AUTH_URL' in view}/${'NOT_A_VARIABLE' in view}, keys ${Object.keys(view).length}, write: ${write}`,
  };
}

afterEach(() => {
  process.env = realEnv;
});

describe('Portal env: parsed result', () => {
  it('a full environment', () => {
    expect(loadEnv(full)).toMatchInlineSnapshot(`
      {
        "AUTH_COOKIE_DOMAIN": ".example.test",
        "BETTER_AUTH_SECRET": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        "BETTER_AUTH_URL": "http://localhost:3300",
        "BILLING_SELLER_ADDRESS": "1 Example St|Example City",
        "BILLING_SELLER_NAME": "Example Seller",
        "BILLING_SELLER_TAX_ID": undefined,
        "BILLING_SUPPORT_EMAIL": "help@example.test",
        "BILLING_SUPPORT_REPLY_TIME": undefined,
        "BILLING_TEST_WEBHOOK_SECRET": "dummy-test-webhook-secret",
        "CRON_SECRET": "dummy-cron",
        "DATABASE_URL": "postgres://u:p@localhost:5544/db",
        "DB_POOL_MAX": 12,
        "EMAIL_FROM": "KitStak <billing@example.test>",
        "EMAIL_PROVIDER": "outbox",
        "EMAIL_REPLY_TO": "reply@example.test",
        "GOOGLE_CLIENT_ID": "dummy-google-id",
        "GOOGLE_CLIENT_SECRET": "dummy-google-secret",
        "MICROSOFT_CLIENT_ID": "dummy-ms-id",
        "MICROSOFT_CLIENT_SECRET": "dummy-ms-secret",
        "MICROSOFT_TENANT_ID": "dummy-tenant",
        "NEXT_PUBLIC_APP_URL": "https://portal.example.test/",
        "NEXT_PUBLIC_CREW_URL": "https://crew.example.test",
        "NEXT_PUBLIC_CRM_URL": "https://crm.example.test",
        "NEXT_PUBLIC_LEDGER_URL": "https://ledger.example.test",
        "NEXT_PUBLIC_PRIVACY_URL": "https://site.example.test/legal/privacy",
        "NEXT_PUBLIC_PROJECTS_URL": "https://projects.example.test",
        "NEXT_PUBLIC_PULSE_URL": "https://pulse.example.test",
        "NEXT_PUBLIC_SITE_URL": "https://site.example.test/",
        "NEXT_PUBLIC_TERMS_URL": "https://site.example.test/legal/terms",
        "NEXT_PUBLIC_WMS_URL": "https://wms.example.test",
        "NODE_ENV": "test",
        "RESEND_API_KEY": "dummy-resend-key",
        "STRIPE_AUTOMATIC_TAX": "1",
        "STRIPE_PORTAL_CONFIGURATION_ID": "dummy-bpc",
        "STRIPE_SECRET_KEY": "dummy-stripe-key",
        "STRIPE_WEBHOOK_SECRET": "dummy-stripe-webhook-secret",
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
      `"NODE_ENV DATABASE_URL BETTER_AUTH_SECRET BETTER_AUTH_URL NEXT_PUBLIC_APP_URL TRUSTED_ORIGINS NEXT_PUBLIC_CRM_URL NEXT_PUBLIC_WMS_URL NEXT_PUBLIC_PROJECTS_URL NEXT_PUBLIC_PULSE_URL NEXT_PUBLIC_CREW_URL NEXT_PUBLIC_LEDGER_URL AUTH_COOKIE_DOMAIN TRUST_PROXY WMS_PLATFORM_ORG_SLUG DB_POOL_MAX STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PORTAL_CONFIGURATION_ID STRIPE_AUTOMATIC_TAX BILLING_TEST_WEBHOOK_SECRET CRON_SECRET EMAIL_PROVIDER RESEND_API_KEY EMAIL_FROM EMAIL_REPLY_TO GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET MICROSOFT_TENANT_ID BILLING_SELLER_NAME BILLING_SELLER_ADDRESS BILLING_SELLER_TAX_ID BILLING_SUPPORT_EMAIL BILLING_SUPPORT_REPLY_TIME NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_TERMS_URL NEXT_PUBLIC_PRIVACY_URL"`,
    );
  });

  it('only the required variables: every default', () => {
    expect(loadEnv(required)).toMatchInlineSnapshot(`
      {
        "BETTER_AUTH_SECRET": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        "BETTER_AUTH_URL": "http://localhost:3300",
        "BILLING_SUPPORT_EMAIL": "hello@kitstak.com",
        "DATABASE_URL": "postgres://u:p@localhost:5544/db",
        "DB_POOL_MAX": 5,
        "NEXT_PUBLIC_CREW_URL": "http://localhost:3800",
        "NEXT_PUBLIC_CRM_URL": "http://localhost:3100",
        "NEXT_PUBLIC_LEDGER_URL": "http://localhost:3700",
        "NEXT_PUBLIC_PROJECTS_URL": "http://localhost:3400",
        "NEXT_PUBLIC_PULSE_URL": "http://localhost:3500",
        "NEXT_PUBLIC_SITE_URL": "http://localhost:3600",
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

describe('Portal env: refusals', () => {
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
      'EMAIL_PROVIDER unknown': refusal({ EMAIL_PROVIDER: 'smtp' }),
      'BILLING_SUPPORT_EMAIL not an email': refusal({ BILLING_SUPPORT_EMAIL: 'help' }),
      'NEXT_PUBLIC_SITE_URL not a URL': refusal({ NEXT_PUBLIC_SITE_URL: 'site' }),
      'NEXT_PUBLIC_TERMS_URL not a URL': refusal({ NEXT_PUBLIC_TERMS_URL: 'terms' }),
      'sibling URL not a URL': refusal({ NEXT_PUBLIC_CRM_URL: 'crm' }),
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
        - AUTH_COOKIE_DOMAIN: AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.io (no scheme, no port)",
        "BETTER_AUTH_SECRET missing": "Invalid server environment configuration:
        - BETTER_AUTH_SECRET: Invalid input: expected string, received undefined",
        "BETTER_AUTH_SECRET short": "Invalid server environment configuration:
        - BETTER_AUTH_SECRET: BETTER_AUTH_SECRET must be at least 32 characters",
        "BETTER_AUTH_URL missing": "Invalid server environment configuration:
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL",
        "BETTER_AUTH_URL relative": "Invalid server environment configuration:
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL",
        "BILLING_SUPPORT_EMAIL not an email": "Invalid server environment configuration:
        - BILLING_SUPPORT_EMAIL: Invalid email address",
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
        "EMAIL_PROVIDER unknown": "Invalid server environment configuration:
        - EMAIL_PROVIDER: Invalid option: expected one of "resend"|"outbox"",
        "NEXT_PUBLIC_APP_URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_APP_URL: Invalid URL",
        "NEXT_PUBLIC_SITE_URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_SITE_URL: Invalid URL",
        "NEXT_PUBLIC_TERMS_URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_TERMS_URL: Invalid URL",
        "NODE_ENV unknown": "Invalid server environment configuration:
        - NODE_ENV: Invalid option: expected one of "development"|"test"|"production"",
        "WMS_PLATFORM_ORG_SLUG empty": "Invalid server environment configuration:
        - WMS_PLATFORM_ORG_SLUG: Too small: expected string to have >=1 characters",
        "several at once, in schema order": "Invalid server environment configuration:
        - NODE_ENV: Invalid option: expected one of "development"|"test"|"production"
        - DATABASE_URL: DATABASE_URL must be a postgres:// URL
        - BETTER_AUTH_SECRET: BETTER_AUTH_SECRET must be at least 32 characters
        - BETTER_AUTH_URL: BETTER_AUTH_URL must be an absolute URL
        - AUTH_COOKIE_DOMAIN: AUTH_COOKIE_DOMAIN must be a bare cookie domain like .kitstak.io (no scheme, no port)
        - DB_POOL_MAX: Too small: expected number to be >=1",
        "sibling URL not a URL": "Invalid server environment configuration:
        - NEXT_PUBLIC_CRM_URL: Invalid URL",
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

describe('Portal env: helpers', () => {
  it('outside production', async () => {
    expect(await helpers(full)).toMatchInlineSnapshot(`
      {
        "isProduction": false,
        "legalUrls": "terms=https://site.example.test/legal/terms privacy=https://site.example.test/legal/privacy",
        "trustedOrigins": "http://localhost:3300 https://portal.example.test https://a.example.test https://b.example.test",
        "view": "read http://localhost:3300, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('in production', async () => {
    expect(await helpers({ ...full, NODE_ENV: 'production' })).toMatchInlineSnapshot(`
      {
        "isProduction": true,
        "legalUrls": "terms=https://site.example.test/legal/terms privacy=https://site.example.test/legal/privacy",
        "trustedOrigins": "http://localhost:3300 https://portal.example.test https://a.example.test https://b.example.test",
        "view": "read http://localhost:3300, has true/false, keys 0, write: env is read-only",
      }
    `);
  });

  it('in production with only the required variables: the production sibling addresses', async () => {
    expect(
      await helpers({ ...required, NODE_ENV: 'production', BETTER_AUTH_URL: 'https://portal.example.test' }),
    ).toMatchInlineSnapshot(`
      {
        "isProduction": true,
        "legalUrls": "terms=https://kitstak.com/terms privacy=https://kitstak.com/privacy",
        "trustedOrigins": "https://portal.example.test",
        "view": "read https://portal.example.test, has true/false, keys 0, write: env is read-only",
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
