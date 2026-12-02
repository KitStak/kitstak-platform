import { defineConfig, devices } from '@playwright/test';
import { AUTH_STATE, BASE_URL } from './e2e/support/env';

/**
 * Browser checks against a running dev server (start one first, e.g. `pnpm dev`, or point
 * E2E_BASE_URL at your own port) with the seed loaded. Global setup signs in once as the seeded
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
