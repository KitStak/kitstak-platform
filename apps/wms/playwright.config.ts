import { defineConfig, devices } from '@playwright/test';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import { e2eBaseUrl, storageStatePath } from './tests/e2e/fixtures/roles';

/**
 * E2E runner. A WMS already answering on E2E_BASE_URL (default http://localhost:3000) is used as it
 * is (a dev server, say). Otherwise Playwright makes a production build, only when the source changed,
 * and serves it on DATABASE_URL (apps/ledger/e2e/support/serve.ts, `.next/prod`).
 *
 * Projects:
 *   auth-setup        logs in once per role -> .data/e2e-auth/<role>.json
 *   e2e               every tests/e2e/** suite (admin storage state by default)
 *   dead-click-audit  the crawler (`npm run audit:dead-clicks`)
 */
const baseURL = e2eBaseUrl();
const port = Number(new URL(baseURL).port || 80);
const OUTPUT_ROOT = '.data/playwright';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: `${OUTPUT_ROOT}/test-results`,
  fullyParallel: false,
  workers: process.env.CI ? 2 : 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { outputFolder: `${OUTPUT_ROOT}/report`, open: 'never' }]],
  use: {
    baseURL,
    // Only this machine: a redirect or a link to any other host fails (F-147).
    proxy: LOCAL_ONLY_PROXY,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10_000,
    // Optional override when the pinned Playwright browser build is not installed locally.
    ...(process.env.PW_CHROMIUM_PATH
      ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
      : {}),
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'auth-setup',
      testMatch: /fixtures[\\/]auth\.setup\.ts$/,
    },
    {
      name: 'e2e',
      testIgnore: [/fixtures[\\/]/],
      dependencies: ['auth-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: storageStatePath('admin'),
      },
    },
    {
      name: 'dead-click-audit',
      testMatch: /fixtures[\\/]dead-click-audit\.spec\.ts$/,
      dependencies: ['auth-setup'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: `pnpm exec tsx ../ledger/e2e/support/serve.ts wms ${port} .next-prod`,
    port,
    reuseExistingServer: true,
    stdout: 'ignore',
    stderr: 'pipe',
    // A cold production build takes 1 to 3 minutes.
    timeout: 600_000,
  },
});
