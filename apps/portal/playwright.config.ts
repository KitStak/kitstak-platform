import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, defineConfig, devices } from '@playwright/test';
import { LOCAL_ONLY_PROXY, localUrl } from '@kitstak/config/playwright/local-hosts';

/**
 * Browser tests for signup and billing (docs/billing/SPEC.md section 14.3, docs/billing/TESTING.md).
 *
 * They run against a dev server that is already up, in test gateway mode (no Stripe keys):
 *   deploy/dev/app-start.sh portal
 *   pnpm -F kitstak-portal e2e
 *
 * In CI (or with E2E_SERVERS=all) Playwright starts every server itself, on DATABASE_URL and with the
 * plan gate on. The Portal under test runs on `next dev`, because the test gateway and the outbox do not
 * exist in production. The CRM, WMS, Projects and Pulse run on `next dev` too: a production build names
 * the session cookie `__Secure-...`, so it would not know a person who signed in on the dev Portal. A
 * second Portal runs as a production build for billing-off.spec.ts. No server gets a Stripe or Resend
 * key, so no payment or email leaves the machine.
 *
 * All of those servers and a browser do not fit in 16 GB, so the nightly runs the suite as two jobs:
 * E2E_PART=portal has the specs that need only the Portal, E2E_PART=apps the ones that open another app.
 * Each part starts only its own servers. Without E2E_PART every spec runs.
 *
 * Point at another server with E2E_BASE_URL (default http://localhost:3300). The specs make their own
 * accounts and organizations, read emails from /dev/outbox and move time with the test tools, so
 * they need the local database from docs/billing/DEV.md (E2E_DATABASE_URL to change it).
 *
 * The launcher tile check needs the portal started with ENTITLEMENTS_DEV_ALLOW_ALL=0, and the product
 * app checks need those apps running in that mode. A part that cannot run is skipped and named in the
 * output, never passed silently.
 *
 * One worker: the specs share one database and one clock of test tools per organization, and the
 * auth server rate limits signups per address.
 */
/**
 * Which Chromium to run. E2E_CHROMIUM wins. Otherwise the browser this Playwright version expects,
 * and when that one is not on the machine (a dev container ships one fixed build and says not to
 * download another), the newest headless shell found in the browsers folder.
 */
function chromiumPath(): string | undefined {
  if (process.env.E2E_CHROMIUM) return process.env.E2E_CHROMIUM;
  try {
    if (existsSync(chromium.executablePath())) return undefined;
  } catch {
    // Fall through to the search below.
  }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/opt/pw-browsers';
  if (!existsSync(root)) return undefined;
  const builds = readdirSync(root)
    .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) {
    const candidate = path.join(root, build, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const executablePath = chromiumPath();

const PORTAL_URL = localUrl(process.env.E2E_BASE_URL ?? 'http://localhost:3300', 'E2E_BASE_URL');
const ALL_SERVERS = Boolean(process.env.CI) || process.env.E2E_SERVERS === 'all';
const BILLING_OFF_URL = localUrl(
  process.env.E2E_BILLING_OFF_URL ?? 'http://localhost:3310',
  'E2E_BILLING_OFF_URL',
);
if (ALL_SERVERS) {
  // The specs read these, and each worker loads this file before them.
  process.env.E2E_DATABASE_URL ??= process.env.DATABASE_URL;
  // Checked by localUrl above. Not a plain assignment: the local-hosts test reads that as an unchecked read.
  Object.assign(process.env, { E2E_BILLING_OFF_URL: BILLING_OFF_URL });
}

/** The specs that open another app, found by their use of APP_URLS, so a new spec is always in one part. */
const SPEC_DIR = path.join(__dirname, 'e2e');
const APP_SPECS = readdirSync(SPEC_DIR)
  .filter((name) => name.endsWith('.spec.ts'))
  .filter((name) => readFileSync(path.join(SPEC_DIR, name), 'utf8').includes('APP_URLS'))
  .map((name) => `**/${name}`);

const PART = process.env.E2E_PART || 'all';
if (!['all', 'portal', 'apps'].includes(PART)) {
  throw new Error(`E2E_PART is "${PART}". Use portal or apps, or leave it out to run every spec.`);
}

const OTHER_APPS = {
  crm: 'http://localhost:3100',
  wms: 'http://localhost:3000',
  projects: 'http://localhost:3400',
  pulse: 'http://localhost:3500',
};

/** One server: its own address, the plan gate on, and nothing that reaches a real service. */
const serverEnv = (url: string): Record<string, string> => ({
  BETTER_AUTH_URL: url,
  NEXT_PUBLIC_APP_URL: url,
  // Without this list the Portal does not send a person back to the app they came from.
  TRUSTED_ORIGINS: [PORTAL_URL, ...Object.values(OTHER_APPS)].join(','),
  ENTITLEMENTS_DEV_ALLOW_ALL: '0',
  STRIPE_SECRET_KEY: '',
  STRIPE_WEBHOOK_SECRET: '',
  RESEND_API_KEY: '',
});

function servers() {
  const offEnv = {
    ...serverEnv(BILLING_OFF_URL),
    NEXT_PUBLIC_PORTAL_URL: BILLING_OFF_URL,
    TRUSTED_ORIGINS: BILLING_OFF_URL,
  };
  const offPort = new URL(BILLING_OFF_URL).port;
  const shared = { reuseExistingServer: true, stdout: 'ignore', stderr: 'pipe' } as const;
  const dev = (app: string, url: string, env: Record<string, string> = {}) => ({
    ...shared,
    port: Number(new URL(url).port),
    command: `pnpm exec next dev -p ${new URL(url).port}`,
    cwd: path.resolve(__dirname, '..', app),
    env: { ...serverEnv(url), ...env },
    timeout: 300_000,
  });
  // First, so the build is done before the dev servers take the machine.
  const billingOff = {
    ...shared,
    port: Number(offPort),
    command: `pnpm exec tsx e2e/support/serve.ts portal ${offPort} .next-prod`,
    cwd: path.resolve(__dirname, '../ledger'),
    env: { ...offEnv, E2E_SERVE_SET: Object.keys(offEnv).join(',') },
    timeout: 900_000,
  };
  const otherApps = [
    dev('crm', OTHER_APPS.crm),
    dev('wms', OTHER_APPS.wms, { SCHEDULER_ENABLED: '0' }),
    dev('projects', OTHER_APPS.projects),
    dev('pulse', OTHER_APPS.pulse),
  ];
  return [
    ...(PART === 'apps' ? [] : [billingOff]),
    dev('portal', PORTAL_URL),
    ...(PART === 'portal' ? [] : otherApps),
  ];
}

export default defineConfig({
  testDir: './e2e',
  testMatch: PART === 'apps' ? APP_SPECS : '**/*.spec.ts',
  testIgnore: PART === 'portal' ? APP_SPECS : undefined,
  outputDir: './test-results',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  webServer: ALL_SERVERS ? servers() : undefined,
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: PORTAL_URL,
    // Only this machine: a redirect or a link to any other host fails (F-147).
    proxy: LOCAL_ONLY_PROXY,
    navigationTimeout: 90_000,
    actionTimeout: 30_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
});
