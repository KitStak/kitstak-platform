import { defineConfig, devices } from '@playwright/test';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import { BASE_URL, PHONE_AUTH_STATE, databaseUrl } from './e2e/support/env';

/**
 * Browser checks (docs/crew/SPEC.md section 13), the same fast harness as the Ledger suite
 * (apps/ledger/AGENTS.md, "Browser flows"):
 * - Database: never the dev one. Global setup clones it into `<dev name>_crew_e2e` when it is missing or
 *   the dev schema moved on, runs the Crew seed for every org with `--reset-clock` once a day (or when the
 *   Crew code changed), makes the clock test people (numbers 9901 to 9909 at MLT1, PIN 2468) and a phone
 *   clock test login, and snapshots every app table. Each test starts by putting back only the tables
 *   written since (support/test.ts, about a second, no dropped connections), so flow 7 approving the
 *   MLT1 week or flow 10's rollover never leak into the next test. E2E_RESEED=1 forces the seed.
 * - Server: a production build (offline hydration of the kiosk never works under `next dev`), built only
 *   when the source changed (apps/ledger/e2e/support/serve.ts, `.next/prod`, E2E_REBUILD=1 forces it),
 *   then `next start` on the e2e database. A Crew already answering on E2E_BASE_URL is reused; global
 *   setup refuses one that is not on the e2e database.
 * - Projects: the kiosk on a 1024 x 768 tablet, the phone clock 390 wide, the desk flows 1440 and 390 wide
 *   in light and dark. The flows share one database, so they run one at a time.
 */
const port = Number(new URL(BASE_URL).port || 80);
const serverEnv = {
  DATABASE_URL: databaseUrl(),
  DIRECT_URL: databaseUrl(),
  DATABASE_URL_UNPOOLED: databaseUrl(),
};

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  globalSetup: './e2e/global-setup.ts',
  webServer: {
    command: `pnpm exec tsx ../ledger/e2e/support/serve.ts crew ${port} .next-prod`,
    port,
    reuseExistingServer: true,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { ...serverEnv, E2E_SERVE_SET: Object.keys(serverEnv).join(',') },
    // A cold production build takes 1 to 3 minutes.
    timeout: 600_000,
  },
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    // Only this machine: a redirect or a link to any other host fails (F-147).
    proxy: LOCAL_ONLY_PROXY,
    navigationTimeout: 90_000,
    actionTimeout: 20_000,
    // A trace for a failed flow with DOM snapshots but no screencast (the Ledger suite's choice); E2E_TRACE=full records it too.
    trace:
      process.env.E2E_TRACE === 'full'
        ? 'retain-on-failure'
        : { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true },
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : undefined,
  },
  projects: [
    {
      name: 'tablet-light',
      testMatch: /kiosk.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1024, height: 768 },
        hasTouch: true,
        colorScheme: 'light',
      },
    },
    {
      name: 'tablet-dark',
      testMatch: /kiosk\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1024, height: 768 },
        hasTouch: true,
        colorScheme: 'dark',
      },
    },
    // Flows 7, 8, 10 and 11 (approve the week, payroll export, time off, labor plan) and Phase 6 skills: 1440 and 390 wide, light and dark.
    {
      name: 'desk-light',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan|import)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    },
    {
      name: 'desk-dark',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan|import)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, colorScheme: 'dark' },
    },
    {
      name: 'phone-light',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan|import)\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'light' },
    },
    {
      name: 'phone-dark',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan|import)\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
    },
    {
      name: 'phone',
      testMatch: /phone-clock\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, storageState: PHONE_AUTH_STATE },
    },
  ],
});
