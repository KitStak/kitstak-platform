/**
 * Readies the e2e database, then signs in once and saves each session the flows use: the phone clock
 * test login, the MLT1 supervisor and the payroll user (flows 7 and 8).
 *   1. clones the dev database into the Crew e2e one when it is missing or the dev schema moved on
 *      (apps/ledger/e2e/support/e2e-db.ts; a rebuild drops the saved sessions);
 *   2. puts back the last run's snapshot; when it was taken today from the same Crew code that is all,
 *      otherwise it runs the Crew seed for every org with `--reset-clock` (the clock story again with
 *      today's dates), makes the clock test people and takes the snapshot every test starts from
 *      (support/test.ts). E2E_RESEED=1 always seeds.
 */
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { request } from '@playwright/test';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import { contentKey } from '../../ledger/e2e/support/content-key';
import {
  ensureE2eDatabase,
  hasSnapshot,
  restoreSnapshot,
  snapshotKey,
  takeSnapshot,
} from '../../ledger/e2e/support/e2e-db';
import {
  BASE_URL,
  PAYROLL_AUTH_STATE,
  PAYROLL_EMAIL,
  PHONE_AUTH_STATE,
  SUPERVISOR_AUTH_STATE,
  SUPERVISOR_EMAIL,
  databaseUrl,
  devDatabaseUrl,
  seedPassword,
} from './support/env';
import { PHONE_EMAIL, resetTestPeople, withDb } from './support/db';
import { reseedClock } from './support/weeks';

/**
 * What the snapshot depends on: the day (the seed is dated today; the local, UTC and site days, so it
 * is redone when any turns over), the Crew code (the seed lives in src/server/db/seed), the shared
 * packages and this setup. Same key: the snapshot is the seed.
 */
function seedKey(): string {
  const now = new Date();
  const days = [undefined, 'UTC', 'America/New_York', 'America/Los_Angeles']
    .map((timeZone) => now.toLocaleDateString('en-CA', { timeZone }))
    .join(' ');
  return `${days} ${contentKey(['apps/crew/src', 'apps/crew/package.json', 'packages', 'apps/crew/e2e/global-setup.ts', 'apps/crew/e2e/support'])}`;
}

async function readyDatabase(): Promise<void> {
  const url = databaseUrl();
  const started = Date.now();
  const name = new URL(url).pathname.slice(1);
  if (await ensureE2eDatabase(devDatabaseUrl(), url))
    await rm(path.dirname(PHONE_AUTH_STATE), { recursive: true, force: true });
  const key = seedKey();
  const current = await snapshotKey(url);
  if (await hasSnapshot(url)) await restoreSnapshot(url);
  if (current === key && process.env.E2E_RESEED !== '1') {
    process.stdout.write(
      `e2e: database ${name} put back to today's seed in ${Math.round((Date.now() - started) / 1000)} s\n`,
    );
    return;
  }
  reseedClock(['--org=all']);
  await resetTestPeople();
  await takeSnapshot(url, key);
  process.stdout.write(
    `e2e: database ${name} seeded and snapshotted in ${Math.round((Date.now() - started) / 1000)} s\n`,
  );
}

async function signIn(email: string, statePath: string): Promise<void> {
  // Mutating requests must carry a trusted Origin (the proxy and Better Auth both check it).
  const context = await request.newContext({
    proxy: LOCAL_ONLY_PROXY,
    baseURL: BASE_URL,
    extraHTTPHeaders: { origin: BASE_URL },
  });
  try {
    const response = await context.post('/api/auth/sign-in/email', {
      data: { email, password: seedPassword(), rememberMe: true },
      timeout: 120_000,
    });
    if (!response.ok()) {
      throw new Error(
        `Sign in as ${email} failed (HTTP ${response.status()}): ${(await response.text()).slice(0, 300)}. Is the seed loaded and Crew running at ${BASE_URL}?`,
      );
    }
    await mkdir(path.dirname(statePath), { recursive: true });
    await context.storageState({ path: statePath });
  } finally {
    await context.dispose();
  }
}

export default async function globalSetup(): Promise<void> {
  await readyDatabase();
  await signIn(PHONE_EMAIL, PHONE_AUTH_STATE);
  // A server reused from before (one on the dev database) would sign in somewhere else: the session must be here.
  const fresh = await withDb((client) =>
    client.query(
      `select 1 from core.session s join core."user" u on u.id = s.user_id where u.email = $1 and s.created_at > now() - interval '5 minutes'`,
      [PHONE_EMAIL],
    ),
  );
  if (fresh.rowCount === 0)
    throw new Error(
      `The Crew at ${BASE_URL} is not on the e2e database ${new URL(databaseUrl()).pathname.slice(1)}. Stop it and let Playwright start the e2e server.`,
    );
  await signIn(SUPERVISOR_EMAIL, SUPERVISOR_AUTH_STATE);
  await signIn(PAYROLL_EMAIL, PAYROLL_AUTH_STATE);
}
