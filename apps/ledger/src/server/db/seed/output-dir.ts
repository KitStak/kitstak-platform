/**
 * Where the seed and the browser checks write their files: the seed's bank statements, the signed in
 * session, Playwright traces and step screenshots.
 *
 * It must be OUTSIDE the Turbopack root (the monorepo root). Turbopack watches every file under it,
 * so when Playwright wrote traces and screenshots to `apps/ledger/test-results` each write started a
 * recompile and a page refresh in the running dev server, which detached the element under test and
 * made more trace files: the page reloaded without end (Phase 10, flow 4). The default is a folder in
 * the system temp dir named after this checkout, so worktrees never share one.
 *
 *   E2E_RESULTS_DIR  overrides it (keep it outside the repo)
 *
 * No imports from the app: the e2e helpers (outside `src/`) read this file too.
 */
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/** apps/ledger, from src/server/db/seed. */
const LEDGER_DIR = path.resolve(__dirname, '..', '..', '..', '..');

function checkoutKey(dir: string): string {
  const normal = process.platform === 'win32' ? dir.toLowerCase() : dir;
  return createHash('sha256').update(normal).digest('hex').slice(0, 12);
}

/** The root folder for every file the seed and the browser checks write. */
export function e2eResultsDir(): string {
  const chosen = process.env.E2E_RESULTS_DIR?.trim();
  if (chosen) return path.resolve(chosen);
  return path.join(os.tmpdir(), 'kitstak-e2e', `ledger-${checkoutKey(LEDGER_DIR)}`);
}

/** Last month's statements the seed makes (seed step 7) and the bank flow brings in again. */
export function seedStatementsDir(): string {
  return path.join(e2eResultsDir(), 'seed-statements');
}
