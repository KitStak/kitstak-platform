/**
 * Home page search over Ledger invoices (AF-32): a sent invoice shows the customer name it was sent
 * with and is found by that name or the customer's name today; a draft shows the customer as it is
 * now. Runs on the real database in a throwaway organization.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import { rankResults } from '@/lib/search/rank';
import type { SearchContext } from '../context';

vi.mock('server-only', () => ({}));
vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  resolveLedgerAccess: vi.fn(async () => ({ role: 'owner', rights: ['money:read'] })),
}));

const { searchLedger } = await import('./ledger');

const URL = process.env.DATABASE_URL ?? '';

async function ready(): Promise<boolean> {
  let reason: string | null = null;
  if (!URL) reason = 'DATABASE_URL is not set';
  else {
    const client = new pg.Client({ connectionString: URL, connectionTimeoutMillis: 2000 });
    try {
      await client.connect();
      const found = await client.query(
        `select 1 from information_schema.columns where table_schema = 'ledger' and table_name = 'invoices' and column_name = 'bill_to_name'`,
      );
      if (found.rows.length === 0)
        reason = 'ledger.invoices.bill_to_name is missing (run the Ledger db:migrate)';
    } catch {
      reason = 'the database does not answer';
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  if (!reason) return true;
  const message = `DATABASE TESTS SKIPPED: ${reason}.`;
  if (process.env.CI === 'true' || process.env.REQUIRE_DB === '1') throw new Error(message);
  process.stderr.write(`\n!!! ${message} !!!\n\n`);
  return false;
}

describe.skipIf(!(await ready()))('Ledger invoices in the home page search', () => {
  const orgId = randomUUID();
  const customerId = randomUUID();
  const sentId = randomUUID();
  const draftId = randomUUID();
  let pool: pg.Pool;

  const search = (query: string) =>
    searchLedger({
      db: createPgDb(pool),
      orgId,
      orgSlug: `portal-search-${orgId.slice(0, 8)}`,
      userId: randomUUID(),
      orgRoleRaw: 'owner',
      query,
      appUrl: { ledger: 'https://ledger.test' } as SearchContext['appUrl'],
    });

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 2 });
    await pool.query(
      `insert into core.organization (id, name, slug, created_at) values ($1, 'Portal search test', $2, now())`,
      [orgId, `portal-search-${orgId.slice(0, 8)}`],
    );
    await pool.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'ZQX', 'Zephyr Quill Today')`,
      [customerId, orgId],
    );
    await pool.query(
      `insert into ledger.invoices (id, org_id, customer_id, kind, number, status, issue_date, bill_to_code, bill_to_name, bill_to_emails)
       values ($1, $2, $3, 'invoice', 'INV-ZQ1', 'sent', current_date, 'ZQX', 'Zephyr Quill Then', '{}'),
              ($4, $2, $3, 'invoice', null, 'draft', current_date, null, null, null)`,
      [sentId, orgId, customerId, draftId],
    );
  });

  afterAll(async () => {
    await pool?.query('delete from core.organization where id = $1', [orgId]);
    await pool?.end();
  });

  test('a sent invoice shows the name it was sent with and is found by it', async () => {
    const query = 'Zephyr Quill Then';
    const rows = rankResults(await search(query), query, 10);
    const sent = rows.find((row) => row.id === sentId);
    expect(sent?.subtitle).toContain('Zephyr Quill Then');
    expect(sent?.subtitle).not.toContain('Today');
    expect(rows.find((row) => row.id === draftId)).toBeUndefined();
  });

  test('the customer name of today still finds the sent invoice, and a draft shows that name', async () => {
    const query = 'Zephyr Quill Today';
    const rows = rankResults(await search(query), query, 10);
    expect(rows.find((row) => row.id === sentId)?.subtitle).toContain('Zephyr Quill Then');
    expect(rows.find((row) => row.id === draftId)?.subtitle).toContain('Zephyr Quill Today');
  });
});
