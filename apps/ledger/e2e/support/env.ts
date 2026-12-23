/**
 * Where the browser checks point and who they sign in as. Local only: the database must be on this
 * machine, because every flow resets it to the seed snapshot first.
 *
 *   E2E_BASE_URL   the running Ledger (default http://localhost:3700)
 *   E2E_WMS_URL    the running WMS, for the Send to Ledger flow (default http://localhost:3000)
 *   E2E_GATE_URL   a second Ledger with the plan check enforced, for flows 13 and 14 (default http://localhost:3701)
 *   E2E_PORTAL_URL the Portal, plan check enforced (default http://localhost:3300)
 *   E2E_CRM_URL    the CRM, plan check enforced (default http://localhost:3100)
 *   E2E_EMAIL      default admin@kitstak.io (the seeded Ledger owner)
 *   E2E_PASSWORD   default: the shared seed password in apps/wms/src/server/db/seed/access.ts
 *   DATABASE_URL   the dev database (apps/ledger/.env.local, then the repo root .env.local); the e2e
 *                  database is cloned from it and named after it with `_e2e` (support/e2e-db.ts)
 *   E2E_DATABASE_URL the e2e database instead (local only, never the dev one)
 *   E2E_SERVERS    prod (default: production builds, rebuilt only when the source changed) or dev
 *   E2E_REBUILD    1 forces the production builds
 *   E2E_RESULTS_DIR traces, screenshots, the session and the seed statements (default: a folder in the
 *                  system temp dir, never inside the repo, see src/server/db/seed/output-dir.ts)
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { localUrl } from '@kitstak/config/playwright/local-hosts';
import { config as loadDotenv } from 'dotenv';
import { e2eResultsDir } from '../../src/server/db/seed/output-dir';

export const LEDGER_DIR = path.resolve(__dirname, '..', '..');
export const ROOT = path.resolve(LEDGER_DIR, '..', '..');

loadDotenv({ path: path.join(LEDGER_DIR, '.env.local'), quiet: true });
loadDotenv({ path: path.join(ROOT, '.env.local'), quiet: true });

export const BASE_URL = localUrl(process.env.E2E_BASE_URL ?? 'http://localhost:3700', 'E2E_BASE_URL');
export const WMS_URL = localUrl(process.env.E2E_WMS_URL ?? 'http://localhost:3000', 'E2E_WMS_URL');
export const GATE_URL = localUrl(process.env.E2E_GATE_URL ?? 'http://localhost:3701', 'E2E_GATE_URL');
export const PORTAL_URL = localUrl(process.env.E2E_PORTAL_URL ?? 'http://localhost:3300', 'E2E_PORTAL_URL');
export const CRM_URL = localUrl(process.env.E2E_CRM_URL ?? 'http://localhost:3100', 'E2E_CRM_URL');
export const ORG_SLUG = 'kitstak';

/**
 * The plan check as SPEC 3.1 runs it in e2e: the dev allow all rule off, so access comes from
 * `core.entitlements` like production. Global setup grants `ledger` to the orgs in
 * `LEDGER_ENTITLED_ORGS` through the real grant path (the `@kitstak/entitlements` grant CLI) and makes
 * sure `NOT_ENTITLED_ORG` has no Ledger, so `northwind-robotics` proves the lock screen and the locked
 * Ledger rows in its sibling apps.
 */
export const KITSTAK_ORG_ID = 'a8155c1c-9d04-4b78-9906-3b0bf51c9d20';
export const LEDGER_ONLY_ORG_ID = '5f0e2c4b-7d1a-4c8e-b3f6-1a9d2e7c4b10';
export const LEDGER_ENTITLED_ORGS = ['kitstak', 'ledger-only'] as const;
export const NOT_ENTITLED_ORG = 'northwind-robotics';
export const GATE_ENV: Readonly<Record<string, string>> = {
  ENTITLEMENTS_DEV_ALLOW_ALL: '0',
};
/** Outside the Turbopack root, so writes here never refresh the dev server's pages (see output-dir.ts). */
export const RESULTS_DIR = e2eResultsDir();
export const AUTH_STATE = path.join(RESULTS_DIR, '.auth', 'admin.json');

export function credentials(): { readonly email: string; readonly password: string } {
  const email = process.env.E2E_EMAIL ?? 'admin@kitstak.io';
  const typed = process.env.E2E_PASSWORD ?? process.env.SEED_PASSWORD;
  if (typed) return { email, password: typed };
  const seed = path.join(ROOT, 'apps', 'wms', 'src', 'server', 'db', 'seed', 'access.ts');
  const found = existsSync(seed)
    ? /DEFAULT_SEED_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(seed, 'utf8'))
    : null;
  if (!found?.[1]) throw new Error('Set E2E_PASSWORD: the WMS seed password was not found.');
  return { email, password: found[1] };
}

/** The password of the northwind-robotics people (the CRM seed's demo password, apps/crm/src/server/db/seed/index.ts). */
export function northwindPassword(): string {
  if (process.env.E2E_NORTHWIND_PASSWORD) return process.env.E2E_NORTHWIND_PASSWORD;
  const seed = path.join(ROOT, 'apps', 'crm', 'src', 'server', 'db', 'seed', 'index.ts');
  const found = existsSync(seed) ? /DEMO_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(seed, 'utf8')) : null;
  if (!found?.[1]) throw new Error('Set E2E_NORTHWIND_PASSWORD: the CRM seed password was not found.');
  return found[1];
}

function localOnly(url: string): string {
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host))
    throw new Error(`The e2e flows reset the database, so they only run against a local one, not ${host}.`);
  return url;
}

/** The dev database (DATABASE_URL): the e2e database is cloned from it, and it is never written by a run. */
export function devDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (apps/ledger/.env.local) to the local dev database.');
  return localOnly(url);
}

/**
 * The database the e2e servers and flows use: E2E_DATABASE_URL, else the dev database's name plus
 * `_e2e` on the same server (kitstak_crewledger -> kitstak_crewledger_e2e). See support/e2e-db.ts.
 */
export function databaseUrl(): string {
  if (process.env.E2E_DATABASE_URL) return localOnly(process.env.E2E_DATABASE_URL);
  const url = new URL(devDatabaseUrl());
  url.pathname = `${url.pathname.replace(/\/+$/, '')}_e2e`;
  return url.toString();
}

/** `prod` (default): production builds (`next build`, then `next start`); `dev`: `next dev` as before. */
export const SERVERS: 'prod' | 'dev' = process.env.E2E_SERVERS === 'dev' ? 'dev' : 'prod';
