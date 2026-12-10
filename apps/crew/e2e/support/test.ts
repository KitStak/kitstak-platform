/**
 * The Playwright `test` every Crew flow uses: the stock one, plus a database put back to the seed
 * snapshot before each test (about a second, only the tables written since; the Ledger suite's
 * snapshot code, apps/ledger/e2e/support/e2e-db.ts). Global setup took that snapshot right after the
 * seed and the test people, so every flow starts from the same rows whatever ran before it.
 */
import { test as base } from '@playwright/test';
import { restoreSnapshot } from '../../../ledger/e2e/support/e2e-db';
import { databaseUrl } from './env';

export const test = base.extend<{ seedRows: void }>({
  seedRows: [
    async ({}, use) => {
      await restoreSnapshot(databaseUrl());
      await use();
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';
export type { BrowserContext, Locator, Page } from '@playwright/test';
