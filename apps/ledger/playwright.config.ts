import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { AUTH_STATE, BASE_URL, CRM_URL, GATE_ENV, GATE_URL, PORTAL_URL, RESULTS_DIR, WMS_URL } from './e2e/support/env';

/**
 * Browser checks against the Ledger and WMS dev servers with the seed loaded. Playwright starts
 * them (`pnpm dev` in apps/ledger and apps/wms) unless they already answer at E2E_BASE_URL and
 * E2E_WMS_URL; flow 3 clicks "Send to Ledger" on the real WMS bill page. Both apps sign in through
 * the same KitStak session cookie, so one sign in covers both on localhost. Global setup signs in once as the seeded
 * Ledger owner. Every flow reseeds the kitstak org's Ledger rows before it starts, so the flows run
 * one at a time against the local database (e2e/support/env.ts refuses a remote one).
 *   E2E_BASE_URL=http://localhost:3711 npx playwright test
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
const gatedLedger = { ...GATE_ENV, NEXT_DIST_DIR: '.next-gate', BETTER_AUTH_URL: GATE_URL, NEXT_PUBLIC_APP_URL: GATE_URL, NEXT_PUBLIC_LEDGER_URL: GATE_URL };
const ledgerOrigins = { NEXT_PUBLIC_LEDGER_URL: GATE_URL };
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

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
  webServer: [
    { command: 'pnpm dev', cwd: __dirname, port: Number(new URL(BASE_URL).port || 80), reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
    { command: 'pnpm dev', cwd: path.resolve(__dirname, '..', 'wms'), port: Number(new URL(WMS_URL).port || 80), reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
    { command: `pnpm exec next dev -p ${port(GATE_URL)}`, cwd: __dirname, port: port(GATE_URL), env: gatedLedger, reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
    { command: `pnpm exec next dev -p ${port(PORTAL_URL)}`, cwd: path.resolve(__dirname, '..', 'portal'), port: port(PORTAL_URL), env: { ...GATE_ENV, ...ledgerOrigins }, reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
    { command: `pnpm exec next dev -p ${port(CRM_URL)}`, cwd: path.resolve(__dirname, '..', 'crm'), port: port(CRM_URL), env: { ...GATE_ENV, ...ledgerOrigins }, reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
  ],
  use: {
    baseURL: BASE_URL,
    storageState: AUTH_STATE,
    navigationTimeout: 120_000,
    actionTimeout: 30_000,
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : undefined,
  },
  projects: [
    { name: 'desktop-light', use: { ...desktop, colorScheme: 'light' } },
    { name: 'desktop-dark', use: { ...desktop, colorScheme: 'dark' } },
    { name: 'phone-light', use: { ...phone, colorScheme: 'light' } },
    { name: 'phone-dark', use: { ...phone, colorScheme: 'dark' } },
  ],
});
