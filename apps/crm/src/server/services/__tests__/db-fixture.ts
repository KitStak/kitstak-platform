/**
 * Integration-test fixture: isolated organizations + users created directly in the dev
 * database (embedded Postgres on 5544) and removed afterwards. Without a database
 * the tests are skipped locally, so the unit suite stays runnable anywhere, and fail in CI.
 */
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { inArray } from 'drizzle-orm';
import pg from 'pg';

// Next's env loader skips `.env.local` when NODE_ENV=test, so load it explicitly (never overrides).
loadDotenv({ path: path.resolve(process.cwd(), '.env.local'), quiet: true });

/**
 * What to do when the database is not ready for a suite: in CI (`CI=true`) or with `REQUIRE_DB=1`
 * the suite fails, so its tests are never skipped silently (F-224); anywhere else a warning says
 * why they are skipped.
 */
function reportNotReady(reason: string): void {
  const message = `DATABASE TESTS SKIPPED: ${reason}. Set DATABASE_URL to a migrated database to run them.`;
  if (process.env.CI === 'true' || process.env.REQUIRE_DB === '1') throw new Error(message);
  process.stderr.write(`\n\u001b[33m!!! ${message} !!!\u001b[0m\n\n`);
}

/**
 * True when the database answers and the `crm` schema is migrated. Throws in CI (or with
 * `REQUIRE_DB=1`) instead of returning false.
 */
export async function databaseAvailable(): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  let missing: string | null = null;
  if (!url) missing = 'DATABASE_URL is not set';
  else {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1_500 });
    try {
      await client.connect();
      for (const table of ['crm.items']) {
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
  if (missing) reportNotReady(missing);
  return missing === null;
}

type Role = 'owner' | 'admin' | 'member' | 'viewer' | 'guest';

export interface TestOrg {
  readonly orgId: string;
  readonly users: Record<string, { id: string; role: Role }>;
}

export async function createTestOrgs(specs: ReadonlyArray<{ key: string; users: Record<string, Role> }>) {
  const { db } = await import('@/server/db');
  const { member, organization, user } = await import('@/server/db/schema');
  const suffix = Math.random().toString(36).slice(2, 10);
  const orgs: Record<string, TestOrg> = {};
  const userIds: string[] = [];
  const orgIds: string[] = [];
  for (const spec of specs) {
    const [org] = await db
      .insert(organization)
      .values({ name: `Test ${spec.key}`, slug: `test-${spec.key}-${suffix}`, createdAt: new Date() })
      .returning();
    if (!org) throw new Error('org insert failed');
    orgIds.push(org.id);
    const users: Record<string, { id: string; role: Role }> = {};
    for (const [userKey, role] of Object.entries(spec.users)) {
      const [created] = await db
        .insert(user)
        // People who proved their email, as the shared invite rule asks of an inviter (billing
        // review round 5: the CRM invite door runs the same rules as every other door).
        .values({
          name: `${userKey} ${spec.key}`,
          email: `${userKey}.${spec.key}.${suffix}@test.example`,
          emailVerified: true,
        })
        .returning();
      if (!created) throw new Error('user insert failed');
      userIds.push(created.id);
      await db
        .insert(member)
        .values({ organizationId: org.id, userId: created.id, role, createdAt: new Date() });
      users[userKey] = { id: created.id, role };
    }
    orgs[spec.key] = { orgId: org.id, users };
  }
  const cleanup = async () => {
    if (orgIds.length) await db.delete(organization).where(inArray(organization.id, orgIds));
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  };
  return { orgs, cleanup };
}

export async function ctxFor(org: TestOrg, userKey: string) {
  const { db } = await import('@/server/db');
  const entry = org.users[userKey];
  if (!entry) throw new Error(`unknown test user ${userKey}`);
  return { db, orgId: org.orgId, userId: entry.id, roles: [entry.role] } as const;
}
