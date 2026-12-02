/**
 * Where the browser checks point and who they sign in as. Local dev only: the database must be on
 * this machine, because every flow reseeds the kitstak org's Ledger rows first.
 *
 *   E2E_BASE_URL   the running Ledger (default http://localhost:3700)
 *   E2E_WMS_URL    the running WMS, for the Send to Ledger flow (default http://localhost:3000)
 *   E2E_EMAIL      default admin@kitstak.io (the seeded Ledger owner)
 *   E2E_PASSWORD   default: the shared seed password in apps/wms/src/server/db/seed/access.ts
 *   DATABASE_URL   default: apps/ledger/.env.local, then the repo root .env.local
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

export const LEDGER_DIR = path.resolve(__dirname, '..', '..');
const ROOT = path.resolve(LEDGER_DIR, '..', '..');

loadDotenv({ path: path.join(LEDGER_DIR, '.env.local'), quiet: true });
loadDotenv({ path: path.join(ROOT, '.env.local'), quiet: true });

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3700';
export const WMS_URL = process.env.E2E_WMS_URL ?? 'http://localhost:3000';
export const ORG_SLUG = 'kitstak';
export const AUTH_STATE = path.join(LEDGER_DIR, 'test-results', '.auth', 'admin.json');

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

/** The local database the dev server uses. Refuses anything that is not on this machine. */
export function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (apps/ledger/.env.local) to the local dev database.');
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host))
    throw new Error(`The e2e flows reseed the database, so they only run against a local one, not ${host}.`);
  return url;
}
