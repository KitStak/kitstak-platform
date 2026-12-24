/**
 * Helpers for tests that run against the local database. Each suite makes its own throwaway
 * organization (so suites can run next to people using the dev database) and removes it at the
 * end; the org cascade removes every `ledger` row with it.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { DomainContext } from '@/server/domain/_shared';
import type { OrgRole } from '@/lib/permissions';

export const TEST_DATABASE_URL = process.env.DATABASE_URL ?? '';

/** True in CI and with `REQUIRE_DB=1`, where a database suite may not be skipped. */
const mustRun = () => process.env.CI === 'true' || process.env.REQUIRE_DB === '1';

/**
 * What to do when the database is not ready for a suite: in CI (`CI=true`) or with `REQUIRE_DB=1`
 * the suite fails, so its tests are never skipped silently (F-224); anywhere else a warning says
 * why they are skipped.
 */
function reportNotReady(reason: string): void {
  const message = `DATABASE TESTS SKIPPED: ${reason}. Set DATABASE_URL to a migrated database to run them.`;
  if (mustRun()) throw new Error(message);
  process.stderr.write(`\n\u001b[33m!!! ${message} !!!\u001b[0m\n\n`);
}

/**
 * True when the database answers and the `ledger` schema is migrated. Throws in CI (or with
 * `REQUIRE_DB=1`) instead of returning false. There it also throws when the plain role of the database
 * guard is not ready, because the suites that need it would skip on `dbGuardStatus().ready`.
 */
export async function databaseReady(): Promise<boolean> {
  let missing: string | null = null;
  if (!TEST_DATABASE_URL) missing = 'DATABASE_URL is not set';
  else {
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL, connectionTimeoutMillis: 2000 });
    try {
      await client.connect();
      for (const table of ['ledger.accounts', 'core.organization']) {
        const result = await client.query('select to_regclass($1) is not null as ok', [table]);
        if (result.rows[0]?.ok === true) continue;
        missing = `table ${table} is missing (run the migrations)`;
        break;
      }
    } catch (error) {
      missing = `the database does not answer (${error instanceof Error ? error.message : String(error)})`;
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  if (!missing && mustRun()) {
    const { dbGuardStatus } = await import('@/server/db/system');
    const guard = await dbGuardStatus();
    if (!guard.ready) missing = `the database guard is not ready (${guard.reason})`;
  }
  if (missing) reportNotReady(missing);
  return missing === null;
}

export interface TestOrg {
  readonly orgId: string;
  readonly slug: string;
  /** Adds a person to the org with an org role and returns their context. */
  readonly member: (orgRole: OrgRole, name?: string) => Promise<DomainContext>;
  /** Runs a raw statement (setup and assertions only). */
  readonly query: <T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ) => Promise<T[]>;
  /** Removes the org, its people and every `ledger` row. */
  readonly destroy: () => Promise<void>;
}

/** Makes a throwaway organization. The first member you ask for is usually the owner. */
export async function createTestOrg(label = 'ledger-test'): Promise<TestOrg> {
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
  const orgId = randomUUID();
  const slug = `${label}-${orgId.slice(0, 8)}`;
  const userIds: string[] = [];
  await pool.query('insert into core.organization (id, name, slug, created_at) values ($1, $2, $3, now())', [
    orgId,
    `Test ${slug}`,
    slug,
  ]);
  const query: TestOrg['query'] = async (text, values) => (await pool.query(text, values)).rows;
  return {
    orgId,
    slug,
    query,
    member: async (orgRole, name = `Test ${orgRole}`) => {
      const userId = randomUUID();
      userIds.push(userId);
      await pool.query(
        'insert into core."user" (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, now(), now())',
        [userId, name, `${userId}@ledger-test.example`],
      );
      await pool.query(
        'insert into core.member (id, organization_id, user_id, role, created_at) values ($1, $2, $3, $4, now())',
        [randomUUID(), orgId, userId, orgRole],
      );
      return { orgId, orgSlug: slug, userId, userName: name, orgRole, actorKind: 'user' };
    },
    destroy: async () => {
      await pool.query('delete from core.organization where id = $1', [orgId]);
      if (userIds.length > 0)
        await pool.query('delete from core."user" where id = any($1::uuid[])', [userIds]);
      await pool.end();
    },
  };
}
