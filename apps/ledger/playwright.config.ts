import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import {
  AUTH_STATE,
  BASE_URL,
  CRM_URL,
  databaseUrl,
  GATE_ENV,
  GATE_URL,
  PORTAL_URL,
  RESULTS_DIR,
  SERVERS,
  WMS_URL,
} from './e2e/support/env';

/**
 * Browser checks against the Ledger, WMS, Portal and CRM with the seed loaded. Playwright starts the
 * servers unless they already answer on their ports; flow 3 clicks "Send to Ledger" on the real WMS
 * bill page. The apps sign in through the same KitStak session cookie, so one sign in covers them all
 * on localhost. Global setup readies the e2e database (support/e2e-db.ts: cloned from the dev
 * database, the kitstak org seeded once, then a snapshot) and signs in once as the seeded Ledger
 * owner. Every flow first puts the snapshot back (about a second), so the flows run one at a time.
 *
 * Servers (E2E_SERVERS): `prod` (default) runs production builds, `next build` (only when the source
 * changed, support/serve.ts) and `next start`, into `.next/prod` and `.next/gateprod` beside any dev
 * server; `dev` runs `next dev` as before. Either way every server uses the e2e database, never the
 * dev one, and the WMS scheduler is off (no background job writes while a flow runs).
 *
 * Flows 13 and 14 need the plan check enforced (SPEC 3.1: ENTITLEMENTS_DEV_ALLOW_ALL=0, so access
 * comes from core.entitlements; global setup grants ledger to kitstak and ledger-only through the
 * grant CLI and leaves northwind-robotics without it), so a second Ledger runs on E2E_GATE_URL
 * with its own build folder, and the Portal and CRM run with the same rule. The other flows keep
 * the dev rule on E2E_BASE_URL.
 *
 * SPEC 13: each phase's flows pass at 1440 and 390 wide, in light and in dark (4 projects).
 */
const port = (url: string) => Number(new URL(url).port || 80);
const e2eDb = { DATABASE_URL: databaseUrl(), DIRECT_URL: databaseUrl() };
const gatedLedger = {
  ...GATE_ENV,
  NEXT_DIST_DIR: '.next-gate',
  NEXT_PUBLIC_LEDGER_URL: GATE_URL,
};
const ledgerOrigins = { NEXT_PUBLIC_LEDGER_URL: GATE_URL };
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

interface Server {
  readonly app: string;
  readonly url: string;
  /** What `E2E_SERVERS=dev` runs (as before this file served production builds). */
  readonly dev: string;
  /** The production build folder (inside `.next/`, see the app's next.config.ts). */
  readonly dist: string;
  readonly env: Readonly<Record<string, string>>;
}

const servers: readonly Server[] = [
  { app: 'ledger', url: BASE_URL, dev: 'pnpm dev', dist: '.next-prod', env: {} },
  { app: 'wms', url: WMS_URL, dev: 'pnpm dev', dist: '.next-prod', env: { SCHEDULER_ENABLED: '0' } },
  {
    app: 'ledger',
    url: GATE_URL,
    dev: `pnpm exec next dev -p ${port(GATE_URL)}`,
    dist: '.next-gateprod',
    env: gatedLedger,
  },
  {
    app: 'portal',
    url: PORTAL_URL,
    dev: `pnpm exec next dev -p ${port(PORTAL_URL)}`,
    dist: '.next-prod',
    env: { ...GATE_ENV, ...ledgerOrigins },
  },
  {
    app: 'crm',
    url: CRM_URL,
    dev: `pnpm exec next dev -p ${port(CRM_URL)}`,
    dist: '.next-prod',
    env: { ...GATE_ENV, ...ledgerOrigins },
  },
];

/** Each server's own address: a value set for the whole run (the nightly job sets the Ledger's) is wrong for the others. */
const ownEnv = (server: Server): Record<string, string> => ({
  BETTER_AUTH_URL: server.url,
  NEXT_PUBLIC_APP_URL: server.url,
  ...server.env,
  ...e2eDb,
});

function webServer(server: Server, index: number) {
  const env = ownEnv(server);
  const shared = {
    port: port(server.url),
    reuseExistingServer: true,
    stdout: 'ignore',
    stderr: 'pipe',
  } as const;
  if (SERVERS === 'dev')
    return {
      ...shared,
      command: server.dev,
      cwd: path.resolve(__dirname, '..', server.app),
      env,
      timeout: 300_000,
    };
  return {
    ...shared,
    // serve.ts drops the Ledger .env.local values Playwright inherited for a sibling app, except these.
    command: `pnpm exec tsx e2e/support/serve.ts ${server.app} ${port(server.url)} ${server.dist}`,
    cwd: __dirname,
    env: {
      ...env,
      E2E_SERVE_SET: Object.keys(env).join(','),
      // The first server builds every stale app, 3 at a time, before the others start.
      ...(index === 0
        ? {
            E2E_BUILD_ALL: JSON.stringify(
              servers.map((other) => ({
                app: other.app,
                port: String(port(other.url)),
                dist: other.dist,
                env: ownEnv(other),
              })),
            ),
          }
        : {}),
    },
    // Cold production builds take 1 to 7 minutes per app (WMS is the slowest).
    timeout: 1_200_000,
  };
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // Outside the repo: trace and screenshot writes under apps/ledger made Turbopack refresh the page
  // being tested without end (src/server/db/seed/output-dir.ts).
  outputDir: path.join(RESULTS_DIR, 'test-results'),
  globalSetup: './e2e/global-setup.ts',
  timeout: 300_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  webServer: servers.map(webServer),
  use: {
    baseURL: BASE_URL,
    // Only this machine: a redirect or a link to any other host fails (F-147).
    proxy: LOCAL_ONLY_PROXY,
    storageState: AUTH_STATE,
    navigationTimeout: 120_000,
    actionTimeout: 30_000,
    // A trace for a failed flow, with DOM snapshots but no screencast: recording the screencast for every flow
    // made the run about a third slower. E2E_TRACE=full records it too.
    trace:
      process.env.E2E_TRACE === 'full'
        ? 'retain-on-failure'
        : { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true },
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : undefined,
  },
  projects: [
    { name: 'desktop-light', use: { ...desktop, colorScheme: 'light' } },
    { name: 'desktop-dark', use: { ...desktop, colorScheme: 'dark' } },
    { name: 'phone-light', use: { ...phone, colorScheme: 'light' } },
    { name: 'phone-dark', use: { ...phone, colorScheme: 'dark' } },
  ],
});
