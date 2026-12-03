import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, PHONE_AUTH_STATE } from './e2e/support/env';

/**
 * Browser checks (docs/crew/SPEC.md section 13) against a running Crew with the seed loaded. Use a
 * production build: offline hydration of the kiosk never works under `next dev`.
 *   pnpm build && pnpm start          (port 3800, or your own port with E2E_BASE_URL)
 *   pnpm e2e
 * Global setup makes the clock test people (numbers 9901 to 9909 at MLT1, PIN 2468) and a phone
 * clock test login; global teardown removes them (set E2E_KEEP_PEOPLE=1 to keep them). The flows
 * share those rows, so they run one at a time against the local database (e2e/support/env.ts refuses
 * a remote one). The kiosk runs on a 1024 x 768 tablet, the phone clock 390 wide.
 * Global setup also signs in the MLT1 supervisor (j.okafor@) and payroll (finance@) for flows 7 and 8
 * (approve-week, payroll-export), which run 1440 and 390 wide in light and dark. Flow 7 approves and
 * reopens the seeded MLT1 week, so the next run puts it back with `db:seed --reset-clock` (about 45 s).
 * Flow 10 (time-off) gives the phone clock test person two published shifts (yesterday and today), runs the
 * day rollover with `db:rollover`, and removes what it made afterwards (e2e/support/time-off.ts).
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    navigationTimeout: 90_000,
    actionTimeout: 20_000,
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : undefined,
  },
  projects: [
    {
      name: 'tablet-light',
      testMatch: /kiosk.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 }, hasTouch: true, colorScheme: 'light' },
    },
    {
      name: 'tablet-dark',
      testMatch: /kiosk\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 768 }, hasTouch: true, colorScheme: 'dark' },
    },
    // Flows 7, 8, 10 and 11 (approve the week, payroll export, time off, labor plan) and Phase 6 skills: 1440 and 390 wide, light and dark.
    {
      name: 'desk-light',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, colorScheme: 'light' },
    },
    {
      name: 'desk-dark',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, colorScheme: 'dark' },
    },
    {
      name: 'phone-light',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan)\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'light' },
    },
    {
      name: 'phone-dark',
      testMatch: /(approve-week|payroll-export|time-off|skills|plan|sign-in|lead-scan)\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
    },
    {
      name: 'phone',
      testMatch: /phone-clock\.spec\.ts/,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, storageState: PHONE_AUTH_STATE },
    },
  ],
});
