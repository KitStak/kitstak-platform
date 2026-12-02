/**
 * Makes the clock test people, then signs in once and saves each session the flows use: the phone clock
 * test login, the MLT1 supervisor and the payroll user (flows 7 and 8).
 */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { request } from '@playwright/test';
import { BASE_URL, PAYROLL_AUTH_STATE, PAYROLL_EMAIL, PHONE_AUTH_STATE, SUPERVISOR_AUTH_STATE, SUPERVISOR_EMAIL, seedPassword } from './support/env';
import { PHONE_EMAIL, resetTestPeople } from './support/db';

async function signIn(email: string, statePath: string): Promise<void> {
  // Mutating requests must carry a trusted Origin (the proxy and Better Auth both check it).
  const context = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { origin: BASE_URL } });
  try {
    const response = await context.post('/api/auth/sign-in/email', {
      data: { email, password: seedPassword(), rememberMe: true },
      timeout: 120_000,
    });
    if (!response.ok()) {
      throw new Error(`Sign in as ${email} failed (HTTP ${response.status()}): ${(await response.text()).slice(0, 300)}. Is the seed loaded and Crew running at ${BASE_URL}?`);
    }
    await mkdir(path.dirname(statePath), { recursive: true });
    await context.storageState({ path: statePath });
  } finally {
    await context.dispose();
  }
}

export default async function globalSetup(): Promise<void> {
  await resetTestPeople();
  await signIn(PHONE_EMAIL, PHONE_AUTH_STATE);
  await signIn(SUPERVISOR_EMAIL, SUPERVISOR_AUTH_STATE);
  await signIn(PAYROLL_EMAIL, PAYROLL_AUTH_STATE);
}
