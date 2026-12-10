/** Test data for the flows: the kitstak org's Ledger seed, put back before each flow, and small reads to find ids and check the books. */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { restoreSnapshot } from './e2e-db';
import { databaseUrl, LEDGER_DIR, LEDGER_ENTITLED_ORGS, NOT_ENTITLED_ORG, ORG_SLUG, ROOT } from './env';

/** How many times a reseed runs before the flow fails: a busy dev server can hold a row lock long enough to fail one run. */
const SEED_TRIES = 2;

/** The seed's own words when it fails: the end of what it wrote to stderr, then stdout. */
function seedOutput(error: unknown): string {
  const failed = error as {
    status?: number | null;
    stderr?: Buffer | string;
    stdout?: Buffer | string;
    message?: string;
  };
  const tail = (value: Buffer | string | undefined) =>
    value ? value.toString().trim().split(/\r?\n/).slice(-40).join('\n') : '';
  // A Windows crash code (0xC0000409 is a native abort with nothing written to stderr) reads better in hex.
  const status =
    typeof failed.status === 'number'
      ? `exit status ${failed.status} (0x${(failed.status >>> 0).toString(16).toUpperCase()})`
      : '';
  const streams = [
    tail(failed.stderr) && `stderr:\n${tail(failed.stderr)}`,
    tail(failed.stdout) && `stdout:\n${tail(failed.stdout)}`,
  ]
    .filter(Boolean)
    .join('\n---\n');
  return [status, streams].filter(Boolean).join('\n') || (failed.message ?? String(error));
}

/**
 * Wipes and rebuilds the kitstak org's Ledger rows (`db:seed`, idempotent, about 30 s); the seed runs Pulse's Ledger sync after the
 * wipe and again at the end. Global setup runs it once, then takes the snapshot `resetToSeed` puts back. A failed run is tried once
 * more; if that fails too, the error carries what the seed printed.
 */
export function seedLedger(): void {
  const url = databaseUrl();
  let last = '';
  for (let attempt = 1; attempt <= SEED_TRIES; attempt += 1) {
    try {
      // A fixed command (the slug is a constant), so a shell string is safe and works with pnpm.cmd on Windows.
      execSync(`pnpm db:seed ${ORG_SLUG}`, {
        cwd: LEDGER_DIR,
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
        stdio: 'pipe',
        timeout: 240_000,
      });
      return;
    } catch (error) {
      last = seedOutput(error);
      process.stderr.write(`seedLedger: try ${attempt} of ${SEED_TRIES} failed:\n${last}\n`);
    }
  }
  throw new Error(`The Ledger seed failed ${SEED_TRIES} times. Last output:\n${last}`);
}

/**
 * Puts the e2e database back to the snapshot global setup took right after the seed: only the tables written since, in one
 * transaction, about a second (support/e2e-db.ts). Every flow starts with it.
 */
export async function resetToSeed(): Promise<void> {
  await restoreSnapshot(databaseUrl());
}

/**
 * Flow 4's own Pulse work: makes sure the client linked to customer `code` has work ready to bill
 * (`pnpm -F kitstak-pulse ledger:work`, Pulse's own `saveRevenue`, so its job stats stay right),
 * adding one earned fee row of `cents` dated today when none of its jobs is ahead of what was billed.
 * The seed bills one job per customer from Ready to bill, so this runs after `resetToSeed`.
 */
export function ensurePulseWork(
  code: string,
  cents: number,
): { readonly added: boolean; readonly jobId: string } {
  if (!/^[A-Z0-9]{1,12}$/.test(code) || !Number.isSafeInteger(cents) || cents <= 0)
    throw new Error('ensurePulseWork: a customer code and whole cents.');
  const url = databaseUrl();
  // Checked above, so a shell string is safe and works with pnpm.cmd on Windows.
  const out = execSync(`pnpm -s ledger:work ${ORG_SLUG} ${code} ${cents}`, {
    cwd: path.join(ROOT, 'apps', 'pulse'),
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
    timeout: 180_000,
  }).toString();
  const lines = out.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]!.trim()) as { added: boolean; jobId: string };
}

/**
 * Runs the manual entitlement CLI (`pnpm --filter @kitstak/entitlements grant`, the same path an
 * operator uses, docs/DEPLOYMENT.md) against the local database. The slugs are constants.
 */
function entitlementCli(action: 'grant' | 'revoke', slug: string): void {
  const url = databaseUrl();
  execSync(`pnpm --filter @kitstak/entitlements grant ${action} ${slug} ledger`, {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
    timeout: 120_000,
  });
}

/**
 * The plan check the gated servers enforce (SPEC 3.1): `kitstak` and `ledger-only` get Ledger
 * through a manual grant; `northwind-robotics` must not have it, so a Ledger row that would open
 * the app there is revoked (a manual revoke reads as locked). Idempotent.
 */
export async function setUpLedgerEntitlements(): Promise<void> {
  for (const slug of LEDGER_ENTITLED_ORGS) entitlementCli('grant', slug);
  const open = await query<{ status: string }>(
    `select e.status from core.entitlements e join core.organization o on o.id = e.org_id
      where o.slug = $1 and e.module = 'ledger' and not (e.status = 'canceled' and e.source = 'manual')`,
    [NOT_ENTITLED_ORG],
  );
  if (open.length > 0) entitlementCli('revoke', NOT_ENTITLED_ORG);
}

export async function query<T extends object>(text: string, values: readonly unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  try {
    const result = await client.query(text, [...values]);
    return result.rows as T[];
  } finally {
    await client.end();
  }
}

export async function one<T extends object>(text: string, values: readonly unknown[] = []): Promise<T> {
  const rows = await query<T>(text, values);
  if (rows.length !== 1) throw new Error(`Expected one row, got ${rows.length}: ${text}`);
  return rows[0]!;
}

const ORG = `(select id from core.organization where slug = '${ORG_SLUG}')`;

export async function customerId(code: string): Promise<string> {
  return (
    await one<{ id: string }>(
      `select id from core.customers where org_id = ${ORG} and code = $1 and deleted_at is null`,
      [code],
    )
  ).id;
}

export interface InvoiceFacts {
  readonly id: string;
  readonly number: string | null;
  readonly status: string;
  readonly balance: string;
}

export async function invoiceByNumber(number: string): Promise<InvoiceFacts> {
  return one<InvoiceFacts>(
    `select id, number, status, balance_cents::text as balance from ledger.invoices where org_id = ${ORG} and number = $1`,
    [number],
  );
}

export async function draftOf(code: string): Promise<InvoiceFacts> {
  return one<InvoiceFacts>(
    `select i.id, i.number, i.status, i.balance_cents::text as balance from ledger.invoices i join core.customers c on c.id = i.customer_id
      where i.org_id = ${ORG} and c.code = $1 and i.kind = 'invoice' and i.status = 'draft' and i.deleted_at is null`,
    [code],
  );
}

/** What the customer holds as credit: unapplied payments plus open credit notes, in cents. */
export async function customerCreditCents(code: string): Promise<bigint> {
  const row = await one<{ cents: string }>(
    `select (coalesce((select sum(p.unapplied_cents) from ledger.payments p where p.org_id = c.org_id and p.customer_id = c.id and p.kind = 'received'), 0)
           + coalesce((select sum(i.balance_cents) from ledger.invoices i where i.org_id = c.org_id and i.customer_id = c.id and i.kind = 'credit_note' and i.status = 'open'), 0))::text as cents
       from core.customers c where c.org_id = ${ORG} and c.code = $1`,
    [code],
  );
  return BigInt(row.cents);
}
