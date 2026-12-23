import { defineConfig, devices } from '@playwright/test';
import { LOCAL_ONLY_PROXY, localUrl } from '@kitstak/config/playwright/local-hosts';

const BASE_URL = localUrl(process.env.E2E_BASE_URL ?? 'http://localhost:3400', 'E2E_BASE_URL');
const port = Number(new URL(BASE_URL).port || 80);

/**
 * Browser checks, each signed in as a seeded demo login. A Projects already answering on E2E_BASE_URL is
 * used as it is (a dev server, say). Otherwise Playwright makes a production build, only when the source
 * changed, and serves it on DATABASE_URL (apps/ledger/e2e/support/serve.ts, `.next/prod`).
 *   E2E_BASE_URL=http://localhost:3421 npx playwright test
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  webServer: {
    command: `pnpm exec tsx ../ledger/e2e/support/serve.ts projects ${port} .next-prod`,
    port,
    reuseExistingServer: true,
    stdout: 'ignore',
    stderr: 'pipe',
    // A cold production build takes 1 to 3 minutes.
    timeout: 600_000,
  },
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    // Only this machine: a redirect or a link to any other host fails (F-147).
    proxy: LOCAL_ONLY_PROXY,
    navigationTimeout: 90_000,
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : undefined,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
});
