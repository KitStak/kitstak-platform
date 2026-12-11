#!/usr/bin/env node
/**
 * Guard for the preview database (fix list F-118). The "Preview database" workflow
 * (.github/workflows/preview-db.yml) runs this before it wipes and reloads the database that Vercel
 * previews use, so a wrong secret can never point that wipe at production.
 *
 *   PREVIEW_DATABASE_URL=... node deploy/preview-db.mjs
 *
 * Exits 0 when PREVIEW_DATABASE_URL is the session pooler address of the preview project, 1
 * otherwise. It never prints the address. On GitHub Actions it masks the password in the job log.
 */
import { pathToFileURL } from 'node:url';

/** The production Supabase project. Never the preview database. */
export const PRODUCTION_REF = 'uvrcwgyzbtcujcbdwjom';

/** The Supabase project that holds the preview database ("KitStak Platform Preview", us-west-1). */
export const PREVIEW_REF = 'umnaggtdhbchktjuqwef';

/** Supabase's shared poolers, such as aws-1-us-west-1.pooler.supabase.com. */
const POOLER_HOST = /^aws-\d+-[a-z]+-[a-z]+-\d+\.pooler\.supabase\.com$/;

/**
 * Checks the preview database address. Only the session pooler of the preview project passes:
 * user `postgres.<PREVIEW_REF>` on a `*.pooler.supabase.com` host, port 5432, database
 * `postgres`, and nothing after it. libpq lets query parameters (`?user=`, `?host=`,
 * `?hostaddr=`, `?dbname=`, `?port=`) override every part of the address, so any `?` or `#` is
 * refused rather than parsed. The direct `db.<ref>` host is IPv6 only, which GitHub
 * runners can't reach, and the transaction pooler (6543) can't run the migrations.
 *
 * @param {string | undefined} raw
 * @returns {{ ok: true, password: string } | { ok: false, reason: string }}
 */
export function checkPreviewDatabaseUrl(raw) {
  if (!raw) return { ok: false, reason: 'PREVIEW_DATABASE_URL is not set.' };
  if (raw.includes(PRODUCTION_REF))
    return { ok: false, reason: 'PREVIEW_DATABASE_URL names the production Supabase project.' };

  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'PREVIEW_DATABASE_URL is not a valid address.' };
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')
    return { ok: false, reason: 'PREVIEW_DATABASE_URL must start with postgres://.' };
  if (decodeURIComponent(url.username) !== `postgres.${PREVIEW_REF}`)
    return {
      ok: false,
      reason: `PREVIEW_DATABASE_URL must sign in as postgres.${PREVIEW_REF}, the preview project.`,
    };
  if (!POOLER_HOST.test(url.hostname))
    return {
      ok: false,
      reason: 'PREVIEW_DATABASE_URL must use a Supabase pooler host (aws-N-<region>.pooler.supabase.com).',
    };
  if (url.port !== '5432')
    return { ok: false, reason: 'PREVIEW_DATABASE_URL must use the session pooler, port 5432.' };
  if (url.pathname !== '/postgres')
    return { ok: false, reason: 'PREVIEW_DATABASE_URL must name the postgres database.' };
  if (raw.includes('?') || raw.includes('#'))
    return {
      ok: false,
      reason: 'PREVIEW_DATABASE_URL must not have query parameters; they can change the target.',
    };
  if (!url.password) return { ok: false, reason: 'PREVIEW_DATABASE_URL has no password.' };

  return { ok: true, password: url.password };
}

function main() {
  const result = checkPreviewDatabaseUrl(process.env.PREVIEW_DATABASE_URL);
  if (!result.ok) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${result.reason}` : result.reason);
    process.exit(1);
  }
  if (process.env.GITHUB_ACTIONS) {
    // GitHub already masks the whole secret; this also hides the password on its own.
    console.log(`::add-mask::${result.password}`);
    console.log(`::add-mask::${decodeURIComponent(result.password)}`);
  }
  console.log(`The preview database address is the session pooler of ${PREVIEW_REF}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
