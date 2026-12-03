/**
 * Keeps Pulse in step with a Ledger reseed (local data only). Pulse holds a billed row for every sent
 * Ledger invoice line and a cost row for every Pulse tagged bill and expense line (`source = 'ledger'`).
 * The seed wipes Ledger's rows, so without this Pulse keeps billed rows for invoices that no longer
 * exist and its Ready to bill reads empty.
 *
 * Ledger never writes Pulse rows itself: this runs Pulse's own Ledger sync once
 * (`pnpm -F kitstak-pulse ledger:sync <slug>`, `runLedgerSync`), which takes those rows out of open
 * months through Pulse's own delete path (job stats worked out again) and brings the fresh ones in.
 * `billed_source` is left as it was: the sync only turns it to `ledger` once Ledger has sent an
 * invoice, and never turns it back. Fail soft: without Pulse in this database (or without the Pulse
 * app beside Ledger) it does nothing and says so.
 */
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

const PULSE_DIR = path.resolve(__dirname, '../../../../../pulse');
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const TIMEOUT_MS = 300_000;
/** Under load (tests or a dev server beside it) one run can time out or lose its connection; it is safe to run again. */
const ATTEMPTS = 3;
const RETRY_WAIT_MS = 5_000;

export interface PulseSyncOutcome {
  readonly ran: boolean;
  readonly status: 'ok' | 'failed' | 'skipped' | 'not_installed';
  readonly message: string;
  readonly billedSource: string | null;
}

async function pulseState(orgId: string): Promise<{ installed: boolean; billedSource: string | null }> {
  return asSystem(
    'seed: read whether Pulse is in this database and where its billed comes from',
    async () => {
      const installed =
        (
          await db.execute<{ ok: boolean }>(
            sql`select to_regclass('pulse.sync_state') is not null and to_regclass('pulse.settings') is not null as ok`,
          )
        ).rows[0]?.ok === true;
      if (!installed) return { installed, billedSource: null };
      const row = (
        await db.execute<{ billed_source: string }>(
          sql`select billed_source from pulse.settings where org_id = ${orgId}::uuid`,
        )
      ).rows[0];
      return { installed, billedSource: row?.billed_source ?? null };
    },
  );
}

/** Where Pulse's billed comes from for the org (`wms` or `ledger`), or null without Pulse. */
export async function pulseBilledSource(orgId: string): Promise<string | null> {
  return (await pulseState(orgId)).billedSource;
}

/** Runs Pulse's Ledger sync for the org once. Never throws: a failure comes back as the outcome. */
export async function syncPulseWithLedger(org: {
  readonly id: string;
  readonly slug: string;
}): Promise<PulseSyncOutcome> {
  const before = await pulseState(org.id);
  if (!before.installed || !existsSync(path.join(PULSE_DIR, 'package.json'))) {
    return {
      ran: false,
      status: 'not_installed',
      message: 'Pulse is not in this database, so there is nothing to keep in step.',
      billedSource: null,
    };
  }
  if (!SLUG.test(org.slug))
    return {
      ran: false,
      status: 'skipped',
      message: `Org slug ${org.slug} is not a plain slug.`,
      billedSource: before.billedSource,
    };
  let last: PulseSyncOutcome = {
    ran: false,
    status: 'failed',
    message: "Pulse's Ledger sync did not run.",
    billedSource: before.billedSource,
  };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    last = runOnce(org.slug, before.billedSource);
    if (last.status !== 'failed') break;
    if (attempt < ATTEMPTS) {
      console.warn(`[seed] Pulse sync try ${attempt} of ${ATTEMPTS} failed (${last.message}). Trying again.`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT_MS * attempt));
    }
  }
  if (!last.ran) return last;
  const after = await pulseState(org.id);
  return { ...last, billedSource: after.billedSource };
}

/** One run of Pulse's sync. The sync is idempotent (it deletes and brings back its own rows), so a retry is safe. */
function runOnce(slug: string, billedSource: string | null): PulseSyncOutcome {
  try {
    // The slug is checked above, so a shell string is safe and works with pnpm.cmd on Windows.
    const out = execSync(`pnpm -s ledger:sync ${slug}`, {
      cwd: PULSE_DIR,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: TIMEOUT_MS,
    }).toString();
    const line = out.trim().split(/\r?\n/).pop() ?? '';
    const result = JSON.parse(line) as { status: 'ok' | 'failed' | 'skipped'; message: string };
    return { ran: true, status: result.status, message: result.message, billedSource };
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return {
      ran: false,
      status: 'failed',
      message: `Pulse's Ledger sync did not run: ${detail}`,
      billedSource,
    };
  }
}
