/**
 * Grants Ledger to the orgs the flows use (the plan check, SPEC 3.1), then signs in once as the
 * seeded Ledger owner and saves the session for every project.
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { request } from '@playwright/test';
import { setUpLedgerEntitlements } from './support/db';
import { AUTH_STATE, BASE_URL, credentials } from './support/env';

export default async function globalSetup(): Promise<void> {
  await setUpLedgerEntitlements();
  const { email, password } = credentials();
  // Mutating requests must carry a trusted Origin (the proxy and Better Auth both check it).
  const context = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { origin: BASE_URL } });
  try {
    const response = await context.post('/api/auth/sign-in/email', {
      data: { email, password, rememberMe: true },
      timeout: 120_000,
    });
    if (!response.ok()) {
      throw new Error(
        `Sign in as ${email} failed (HTTP ${response.status()}): ${(await response.text()).slice(0, 300)}. Is the seed loaded and the server running at ${BASE_URL}?`,
      );
    }
    await mkdir(path.dirname(AUTH_STATE), { recursive: true });
    await context.storageState({ path: AUTH_STATE });
  } finally {
    await context.dispose();
  }
}
