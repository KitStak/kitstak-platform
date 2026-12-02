/**
 * Where the browser checks point and what they read. Local dev only: the flows add and remove their
 * own test people in the local database, so a remote database is refused.
 *
 *   E2E_BASE_URL   the running Crew (default http://localhost:3800). Use a production build
 *                  (`pnpm build && pnpm start`): offline hydration of the kiosk never works under `next dev`.
 *   E2E_PASSWORD   default: the shared seed password in apps/wms/src/server/db/seed/access.ts
 *   DATABASE_URL   default: apps/crew/.env.local, then the repo root .env.local
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';

export const CREW_DIR = path.resolve(__dirname, '..', '..');
const ROOT = path.resolve(CREW_DIR, '..', '..');

loadDotenv({ path: path.join(CREW_DIR, '.env.local'), quiet: true });
loadDotenv({ path: path.join(ROOT, '.env.local'), quiet: true });

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3800';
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
  const found = existsSync(seed) ? /DEFAULT_SEED_PASSWORD\s*=\s*'([^']+)'/.exec(readFileSync(seed, 'utf8')) : null;
  if (!found?.[1]) throw new Error('Set E2E_PASSWORD: the WMS seed password was not found.');
  return found[1];
}

/** The local database the server uses. Refuses anything that is not on this machine. */
export function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL (apps/crew/.env.local) to the local dev database.');
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host))
    throw new Error(`The e2e flows write test people, so they only run against a local database, not ${host}.`);
  return url;
}
