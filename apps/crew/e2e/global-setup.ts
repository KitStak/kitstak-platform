/** Makes the clock test people, then signs the phone clock test login in once and saves its session. */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { request } from '@playwright/test';
import { BASE_URL, PHONE_AUTH_STATE, seedPassword } from './support/env';
import { PHONE_EMAIL, resetTestPeople } from './support/db';

export default async function globalSetup(): Promise<void> {
  await resetTestPeople();
  // Mutating requests must carry a trusted Origin (the proxy and Better Auth both check it).
  const context = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { origin: BASE_URL } });
  try {
    const response = await context.post('/api/auth/sign-in/email', {
      data: { email: PHONE_EMAIL, password: seedPassword(), rememberMe: true },
      timeout: 120_000,
    });
    if (!response.ok()) {
      throw new Error(
        `Sign in as ${PHONE_EMAIL} failed (HTTP ${response.status()}): ${(await response.text()).slice(0, 300)}. Is the seed loaded and Crew running at ${BASE_URL}?`,
      );
    }
    await mkdir(path.dirname(PHONE_AUTH_STATE), { recursive: true });
    await context.storageState({ path: PHONE_AUTH_STATE });
  } finally {
    await context.dispose();
  }
}
