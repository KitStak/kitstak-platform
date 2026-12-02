import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { AUTH_STATE, BASE_URL, WMS_URL } from './e2e/support/env';

/**
 * Browser checks against the Ledger and WMS dev servers with the seed loaded. Playwright starts
 * them (`pnpm dev` in apps/ledger and apps/wms) unless they already answer at E2E_BASE_URL and
 * E2E_WMS_URL; flow 3 clicks "Send to Ledger" on the real WMS bill page. Both apps sign in through
 * the same KitStak session cookie, so one sign in covers both on localhost. Global setup signs in once as the seeded
 * Ledger owner. Every flow reseeds the kitstak org's Ledger rows before it starts, so the flows run
 * one at a time against the local database (e2e/support/env.ts refuses a remote one).
 *   E2E_BASE_URL=http://localhost:3711 npx playwright test
 *
 * SPEC 13: each phase's flows pass at 1440 and 390 wide, in light and in dark (4 projects).
 */
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
const phone = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  globalSetup: './e2e/global-setup.ts',
  timeout: 300_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  webServer: [
    { command: 'pnpm dev', cwd: __dirname, port: Number(new URL(BASE_URL).port || 80), reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
    { command: 'pnpm dev', cwd: path.resolve(__dirname, '..', 'wms'), port: Number(new URL(WMS_URL).port || 80), reuseExistingServer: true, timeout: 300_000, stdout: 'ignore', stderr: 'pipe' },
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
