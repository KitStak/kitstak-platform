/**
 * F-121, against the shared dev Postgres (DATABASE_URL). Everything is written inside a
 * transaction that is rolled back: a throwaway organization, its warehouse schema and users table,
 * and its warehouse entitlement. Skipped when the database or the pulse schema is not available.
 *
 * Proves that a warehouse row that says Owner makes a Pulse admin only while the organization has
 * the warehouse app (view only is enough), and never for an org guest or viewer, and that the
 * warehouse app's access is read by the allow-all rule Pulse reads it with.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { resolvePulseAccess, type BridgeExecutor } from './index';

const url = process.env.DATABASE_URL ?? 'postgres://postgres@localhost:5432/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 1500 });

async function ready(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      `select to_regclass('pulse.member_roles') is not null and to_regclass('pulse.settings') is not null
              and to_regclass('core.wms_tenants') is not null and to_regclass('core.entitlements') is not null as ok`,
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

const available = await ready();
vi.setConfig({ testTimeout: 30_000 });
afterAll(() => pool.end());

class Rollback extends Error {}

type Tx = Parameters<Parameters<ReturnType<typeof drizzle>['transaction']>[0]>[0];

interface World {
  readonly tx: Tx;
  readonly orgId: string;
  /** Adds a person with an org role and a warehouse row of that user type; returns their id. */
  readonly person: (orgRole: string, userType: string, wmsRole?: string) => Promise<string>;
  readonly entitle: (status: string | null, source?: string, periodEnd?: string | null) => Promise<void>;
  readonly access: (userId: string) => ReturnType<typeof resolvePulseAccess>;
}

/** Runs `body` against a throwaway organization with an active warehouse, then rolls it all back. */
async function inWorld(body: (world: World) => Promise<void>): Promise<void> {
  await drizzle(pool)
    .transaction(async (tx) => {
      const orgId = randomUUID();
      const schema = `wms_${orgId.replace(/-/g, '')}`;
      await tx.execute(
        sql`insert into core.organization (id, name, slug, created_at) values (${orgId}::uuid, 'F-121 test', ${`f121-${orgId}`}, now())`,
      );
      await tx.execute(sql`create schema ${sql.identifier(schema)}`);
      await tx.execute(
        sql`create table ${sql.identifier(schema)}.${sql.identifier('users')} (email text not null, user_type text, role text, is_api_user boolean not null default false, is_active boolean not null default true)`,
      );
      await tx.execute(
        sql`insert into core.wms_tenants (org_id, schema_name, status) values (${orgId}::uuid, ${schema}, 'active')`,
      );
      const world: World = {
        tx,
        orgId,
        person: async (orgRole, userType, wmsRole = 'operator') => {
          const userId = randomUUID();
          const email = `${userId}@f121.example`;
          await tx.execute(
            sql`insert into core."user" (id, name, email, email_verified, created_at, updated_at) values (${userId}::uuid, 'F-121 person', ${email}, true, now(), now())`,
          );
          await tx.execute(
            sql`insert into core.member (id, organization_id, user_id, role, created_at) values (${randomUUID()}::uuid, ${orgId}::uuid, ${userId}::uuid, ${orgRole}, now())`,
          );
          await tx.execute(
            sql`insert into ${sql.identifier(schema)}.${sql.identifier('users')} (email, user_type, role) values (${email}, ${userType}, ${wmsRole})`,
          );
          return userId;
        },
        entitle: async (status, source = 'manual', periodEnd = null) => {
          await tx.execute(
            sql`delete from core.entitlements where org_id = ${orgId}::uuid and module = 'wms'`,
          );
          if (status === null) return;
          await tx.execute(
            sql`insert into core.entitlements (org_id, module, status, source, current_period_end) values (${orgId}::uuid, 'wms', ${status}, ${source}, ${periodEnd}::timestamptz)`,
          );
        },
        access: (userId) => resolvePulseAccess(tx as unknown as BridgeExecutor, { orgId, userId }),
      };
      await body(world);
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
}

describe.skipIf(!available)('F-121: the warehouse role in Pulse (database)', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('an org member whose warehouse row says Owner stays a Pulse admin while the warehouse app is on', async () => {
    await inWorld(async (w) => {
      const owner = await w.person('member', 'Owner');
      await w.entitle('active');
      expect(await w.access(owner)).toMatchObject({ role: 'admin', source: 'wms', seesWages: true });
      // View only (a plan that ended) still counts.
      await w.entitle('canceled', 'stripe', '2001-01-01T00:00:00Z');
      expect(await w.access(owner)).toMatchObject({ role: 'admin', source: 'wms' });
    });
  });

  it('the warehouse row is not honored when the warehouse app is locked or absent', async () => {
    await inWorld(async (w) => {
      const owner = await w.person('member', 'Owner');
      await w.entitle(null);
      expect(await w.access(owner)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
      // A manual revoke stays a lock.
      await w.entitle('canceled', 'manual');
      expect(await w.access(owner)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
    });
  });

  it('an org guest or viewer whose warehouse row says Owner is not a Pulse admin', async () => {
    await inWorld(async (w) => {
      await w.entitle('active');
      for (const orgRole of ['guest', 'viewer']) {
        const person = await w.person(orgRole, 'Owner', 'admin');
        expect(await w.access(person)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
      }
    });
  });

  it('reads the allow-all switch by the rule Pulse uses: only an explicit 1 or true lets everything through (F-108)', async () => {
    await inWorld(async (w) => {
      const owner = await w.person('member', 'Owner');
      await w.entitle(null);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', undefined);
      vi.stubEnv('NODE_ENV', 'test');
      expect(await w.access(owner)).toMatchObject({ role: 'none', source: 'org' });
      vi.stubEnv('NODE_ENV', 'production');
      expect(await w.access(owner)).toMatchObject({ role: 'none', source: 'org' });
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      expect(await w.access(owner)).toMatchObject({ role: 'admin', source: 'wms' });
    });
  });

  it('an explicit Pulse row is kept as it is', async () => {
    await inWorld(async (w) => {
      const person = await w.person('member', 'Owner');
      await w.tx.execute(
        sql`insert into pulse.member_roles (org_id, user_id, role, sees_money) values (${w.orgId}::uuid, ${person}::uuid, 'manager', false)`,
      );
      expect(await w.access(person)).toMatchObject({ role: 'manager', source: 'explicit' });
    });
  });
});
