/**
 * Readies the e2e database, then signs in once as the seeded Ledger owner and saves the session for
 * every project:
 *   1. clones the dev database into the e2e one when it is missing or the dev schema moved on
 *      (support/e2e-db.ts; a rebuild drops the saved sessions, which pointed at the old copy);
 *   2. puts back the last run's snapshot; when it was taken today from the same code that is all,
 *      otherwise it seeds the kitstak org's Ledger rows (`db:seed`, dated today), grants Ledger to
 *      the orgs the flows use (the plan check, SPEC 3.1) and takes the snapshot every flow starts
 *      from (`resetToSeed`). E2E_RESEED=1 always seeds.
 */
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { request } from '@playwright/test';
import { LOCAL_ONLY_PROXY } from '@kitstak/config/playwright/local-hosts';
import { contentKey } from './support/content-key';
import { query, seedLedger, setUpLedgerEntitlements } from './support/db';
import { ensureE2eDatabase, hasSnapshot, restoreSnapshot, snapshotKey, takeSnapshot } from './support/e2e-db';
import { AUTH_STATE, BASE_URL, credentials, databaseUrl, devDatabaseUrl } from './support/env';

/**
 * The snapshot must hold the whole seed: every flow starts from it. Flow 8 once ran on a database
 * without the seed's expenses ("No expenses yet" for j.okafor in its trace), so the approver the
 * form fills in from the last expense was empty and "Send for approval" stopped at "Pick who
 * approves it". A seed that left a step out now fails here, before any flow.
 */
async function expectSeeded(): Promise<void> {
  const [row] = await query<{
    invoices: number;
    bills: number;
    expenses: number;
    okafor: number;
    members: number;
  }>(
    `select (select count(*) from ledger.invoices where org_id = o.id)::int as invoices,
            (select count(*) from ledger.bills where org_id = o.id)::int as bills,
            (select count(*) from ledger.expenses where org_id = o.id)::int as expenses,
            (select count(*) from ledger.expenses x join core."user" u on u.id = x.submitted_by
              where x.org_id = o.id and lower(u.email) = 'j.okafor@kitstak.io' and x.approver_id is not null)::int as okafor,
            (select count(*) from ledger.member_roles where org_id = o.id)::int as members
       from core.organization o where o.slug = 'kitstak'`,
  );
  const missing = Object.entries(row ?? {})
    .filter(([, n]) => !n)
    .map(([name]) => name);
  if (!row || missing.length > 0)
    throw new Error(
      `The kitstak Ledger seed is incomplete (none of: ${missing.join(', ') || 'the org'}). Run pnpm db:seed kitstak against the e2e database to see why.`,
    );
}

/**
 * What the snapshot depends on: the day (the seed is dated today; both the local and the UTC day, so
 * it is redone when either turns over), the Ledger's code (the seed lives in src/server/db/seed), the
 * shared packages (core rows, the entitlement CLI) and this setup. Same key: the snapshot is the seed.
 */
function seedKey(): string {
  const now = new Date();
  const days = `${now.toLocaleDateString('en-CA')} ${now.toISOString().slice(0, 10)}`;
  return `${days} ${contentKey(['apps/ledger/src', 'apps/ledger/package.json', 'packages', 'apps/ledger/e2e/global-setup.ts', 'apps/ledger/e2e/support'])}`;
}

async function readyDatabase(): Promise<void> {
  const url = databaseUrl();
  const started = Date.now();
  const name = new URL(url).pathname.slice(1);
  if (await ensureE2eDatabase(devDatabaseUrl(), url))
    await rm(path.dirname(AUTH_STATE), { recursive: true, force: true });
  const key = seedKey();
  const current = await snapshotKey(url);
  if (await hasSnapshot(url)) await restoreSnapshot(url);
  if (current === key && process.env.E2E_RESEED !== '1') {
    await expectSeeded();
    process.stdout.write(
      `e2e: database ${name} put back to today's seed in ${Math.round((Date.now() - started) / 1000)} s\n`,
    );
    return;
  }
  seedLedger();
  await setUpLedgerEntitlements();
  await expectSeeded();
  await takeSnapshot(url, key);
  process.stdout.write(
    `e2e: database ${name} seeded and snapshotted in ${Math.round((Date.now() - started) / 1000)} s\n`,
  );
}

export default async function globalSetup(): Promise<void> {
  await readyDatabase();
  const { email, password } = credentials();
  // Mutating requests must carry a trusted Origin (the proxy and Better Auth both check it).
  const context = await request.newContext({
    proxy: LOCAL_ONLY_PROXY,
    baseURL: BASE_URL,
    extraHTTPHeaders: { origin: BASE_URL },
  });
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
    // A server reused from before (a dev server on the dev database) would sign in somewhere else: the session must be here.
    const [fresh] = await query<{ n: number }>(
      `select count(*)::int as n from core.session s join core."user" u on u.id = s.user_id where lower(u.email) = lower($1) and s.created_at > now() - interval '5 minutes'`,
      [email],
    );
    if (!fresh?.n)
      throw new Error(
        `The server at ${BASE_URL} is not on the e2e database ${new URL(databaseUrl()).pathname.slice(1)}. Stop it and let Playwright start the e2e servers.`,
      );
    await mkdir(path.dirname(AUTH_STATE), { recursive: true });
    await context.storageState({ path: AUTH_STATE });
  } finally {
    await context.dispose();
  }
}
