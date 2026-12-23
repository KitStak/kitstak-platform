/**
 * Helpers for tests that run against the local database. Each suite makes its own throwaway
 * organization and removes it at the end; the org cascade removes every `crew` row with it.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { DomainContext } from '@/server/domain/_shared';
import type { OrgRole } from '@/lib/permissions';

export const TEST_DATABASE_URL = process.env.DATABASE_URL ?? '';

/** True when the database answers and the `crew` schema is migrated. Never throws. */
export async function databaseReady(): Promise<boolean> {
  if (!TEST_DATABASE_URL) return false;
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    const result = await client.query(
      "select to_regclass('crew.people') as people, to_regclass('core.organization') as org",
    );
    return Boolean(result.rows[0]?.people && result.rows[0]?.org);
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export interface TestOrg {
  readonly orgId: string;
  readonly slug: string;
  /** Adds a person to the org with an org role and returns their context. */
  readonly member: (orgRole: OrgRole, name?: string) => Promise<DomainContext>;
  /** Runs a raw statement as the owner (setup and assertions only). */
  readonly query: <T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ) => Promise<T[]>;
  /** Removes the org, its people and every `crew` row. */
  readonly destroy: () => Promise<void>;
}

/** Makes a throwaway organization. The first member you ask for is usually the owner. */
export async function createTestOrg(label = 'crew-test'): Promise<TestOrg> {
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
        [userId, name, `${userId}@crew-test.example`],
      );
      await pool.query(
        'insert into core.member (id, organization_id, user_id, role, created_at) values ($1, $2, $3, $4, now())',
        [randomUUID(), orgId, userId, orgRole],
      );
      return { orgId, orgSlug: slug, userId, userName: name, orgRole, actorKind: 'user' };
    },
    destroy: async () => {
      // core.vendors cascades from the org; crew.people restricts on vendors, so people go first,
      // after the agency submissions that point at them.
      await pool.query('delete from crew.agency_submissions where org_id = $1', [orgId]);
      // Schedule rows (0002) point at people with NO ACTION keys, so they go before people too.
      const schedule = await pool.query("select to_regclass('crew.shifts') is not null as ok");
      if (schedule.rows[0]?.ok) {
        await pool.query('delete from crew.shift_requests where org_id = $1', [orgId]);
        await pool.query('delete from crew.shift_assignments where org_id = $1', [orgId]);
        await pool.query('delete from crew.shifts where org_id = $1', [orgId]);
        await pool.query('update crew.sites set default_template_id = null where org_id = $1', [orgId]);
      }
      // Clock rows (0004) are append only and point at people: purge them first, in one transaction.
      const clock = await pool.query("select to_regclass('crew.punches') is not null as ok");
      if (clock.rows[0]?.ok) {
        await pool.query(
          `begin; set local crew.allow_purge = 'on'; update crew.punches set superseded_by_edit_id = null where org_id = '${orgId}'; delete from crew.punch_edits where org_id = '${orgId}'; delete from crew.punches where org_id = '${orgId}'; delete from crew.kiosk_devices where org_id = '${orgId}'; commit;`,
        );
      }
      await pool.query('delete from crew.people where org_id = $1', [orgId]);
      await pool.query('delete from core.organization where id = $1', [orgId]);
      if (userIds.length > 0)
        await pool.query('delete from core."user" where id = any($1::uuid[])', [userIds]);
      await pool.end();
    },
  };
}

/** Resolves once something waits for one of these advisory locks; fails when `statement` went through instead. */
export async function waitsForLock(
  org: TestOrg,
  statement: Promise<unknown>,
  keys: readonly string[],
): Promise<void> {
  let done = false;
  void statement.then(
    () => (done = true),
    () => (done = true),
  );
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await org.query<{ waiting: boolean }>(
      `select exists (select 1 from pg_locks where locktype = 'advisory' and not granted and objid::bigint in
         (select hashtext(key)::bigint & 4294967295 from unnest($1::text[]) as key)) as waiting`,
      [keys],
    );
    if (row!.waiting) return;
    if (done) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('The second save did not wait for the first one.');
}

/** `waitsForLock` for the locks of a week approval (Crew 0025 and 0026). */
export const waitsForApprovalLock = (
  org: TestOrg,
  statement: Promise<unknown>,
  week?: string,
): Promise<void> =>
  waitsForLock(org, statement, [
    `crew-rules:${org.orgId}`,
    `crew-wages:${org.orgId}`,
    `crew-hours:${org.orgId}:${week ?? ''}`,
  ]);
