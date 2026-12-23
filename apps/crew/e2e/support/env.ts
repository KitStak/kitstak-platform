/**
 * Where the browser checks point and what they read. Local only: every flow puts its database back
 * to the seed snapshot first, so a remote database is refused.
 *
 *   E2E_BASE_URL     the Crew under test (default http://localhost:3800). Playwright serves a production
 *                    build there unless one already answers (offline hydration of the kiosk never works under `next dev`).
 *   E2E_PASSWORD     default: the shared seed password in apps/wms/src/server/db/seed/access.ts
 *   DATABASE_URL     the dev database (apps/crew/.env.local, then the repo root .env.local); the e2e
 *                    database is cloned from it and never the other way (apps/ledger/e2e/support/e2e-db.ts)
 *   E2E_DATABASE_URL the e2e database instead (default: the dev name plus `_crew_e2e`, local only)
 *   E2E_REBUILD      1 forces the production build; E2E_RESEED=1 forces the seed and a new snapshot
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { localUrl } from '@kitstak/config/playwright/local-hosts';
import { config as loadDotenv } from 'dotenv';

export const CREW_DIR = path.resolve(__dirname, '..', '..');
const ROOT = path.resolve(CREW_DIR, '..', '..');

loadDotenv({ path: path.join(CREW_DIR, '.env.local'), quiet: true });
loadDotenv({ path: path.join(ROOT, '.env.local'), quiet: true });

export const BASE_URL = localUrl(process.env.E2E_BASE_URL ?? 'http://localhost:3800', 'E2E_BASE_URL');
export const ORG_SLUG = 'kitstak';
export const SITE_CODE = 'MLT1';
/** Every seeded person, and every test person here, has this PIN (local dev only). */
export const PIN = '2468';
export const PHONE_AUTH_STATE = path.join(CREW_DIR, 'test-results', '.auth', 'phone.json');
/** The MLT1 supervisor (fixes time cards and approves the week) and the payroll user (exports and reopens). */
export const SUPERVISOR_EMAIL = 'j.okafor@kitstak.io';
export const PAYROLL_EMAIL = 'finance@kitstak.io';
export const SUPERVISOR_AUTH_STATE = path.join(CREW_DIR, 'test-results', '.auth', 'supervisor.json');
export const PAYROLL_AUTH_STATE = path.join(CREW_DIR, 'test-results', '.auth', 'payroll.json');

export function seedPassword(): string {
  const typed = process.env.E2E_PASSWORD ?? process.env.SEED_PASSWORD;
  if (typed) return typed;
  const seed = path.join(ROOT, 'apps', 'wms', 'src', 'server', 'db', 'seed', 'access.ts');
  const found = existsSync(seed)
    ? /DEFAULT_SEED_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(seed, 'utf8'))
    : null;
  if (!found?.[1]) throw new Error('Set E2E_PASSWORD: the WMS seed password was not found.');
  return found[1];
}

function localOnly(url: string): string {
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host))
    throw new Error(`The e2e flows reset their database, so they only run against a local one, not ${host}.`);
  return url;
}

/** The dev database (DATABASE_URL): the e2e database is cloned from it, and a run never writes it. */
export function devDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (apps/crew/.env.local) to the local dev database.');
  return localOnly(url);
}

/**
 * The database the e2e server and flows use: E2E_DATABASE_URL, else the dev name plus `_crew_e2e`
 * (kitstak_crewledger -> kitstak_crewledger_crew_e2e), apart from the Ledger suite's copy so the two
 * suites never reset each other's rows.
 */
export function databaseUrl(): string {
  if (process.env.E2E_DATABASE_URL) return localOnly(process.env.E2E_DATABASE_URL);
  const url = new URL(devDatabaseUrl());
  url.pathname = `${url.pathname.replace(/\/+$/, '')}_crew_e2e`;
  return url.toString();
}

/** The env a seed or rollover child process needs to write the e2e database, never the dev one. */
export function e2eDbEnv(): NodeJS.ProcessEnv {
  const url = databaseUrl();
  return {
    ...process.env,
    DATABASE_URL: url,
    DIRECT_URL: url,
    DATABASE_URL_UNPOOLED: url,
    NODE_ENV: 'development',
  };
}
