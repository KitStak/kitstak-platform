/**
 * F-121: the Pulse role that comes from a warehouse user row, against the local database. The
 * throwaway org gets a tiny warehouse schema (`wms_<org hex>`, only `users` and the
 * `shipment_orders` table that marks a usable warehouse). Skipped when no database answers.
 *
 *  - An org member whose warehouse row says Owner keeps today's role (Pulse admin) while the org
 *    has the warehouse app, view only included.
 *  - With the warehouse app locked or never bought, the warehouse row is not honored.
 *  - An org guest or viewer whose warehouse row says Owner is not a Pulse admin.
 *  - People and roles reads the same rule.
 *  - `@kitstak/pulse-bridge` (the Portal launcher and search) answers what Pulse answers, in every
 *    environment: the allow-all switch set either way, or left unset in test and in production.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { resolvePulseAccess, type BridgeExecutor } from '@kitstak/pulse-bridge';
import { TEST_DATABASE_URL, createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { freshPulseAccess, listMemberRoles, requirePulse, setMemberRole } from './test-exports';

const ready = await databaseReady();

describe.skipIf(!ready)('F-121: the warehouse role in Pulse', () => {
  let org: TestOrg;
  let schema: string;
  let owner: DomainContext;
  let member: DomainContext;
  let guest: DomainContext;
  let viewer: DomainContext;
  let bridgePool: pg.Pool | undefined;

  const emailOf = (ctx: DomainContext) => `${ctx.userId}@pulse-test.example`;
  const entitle = async (status: string | null, source = 'manual', periodEnd: string | null = null) => {
    await org.query(`delete from core.entitlements where org_id = $1 and module = 'wms'`, [org.orgId]);
    if (status !== null)
      await org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end) values ($1, 'wms', $2, $3, $4)`,
        [org.orgId, status, source, periodEnd],
      );
    clearEntitlementsCache(org.orgId);
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-wms-role');
    owner = await org.member('owner', 'Role Owner');
    member = await org.member('member', 'Warehouse Owner Member');
    guest = await org.member('guest', 'Warehouse Owner Guest');
    viewer = await org.member('viewer', 'Warehouse Owner Viewer');
    schema = `wms_${org.orgId.replace(/-/g, '')}`;
    await org.query(`create schema "${schema}"`);
    await org.query(`create table "${schema}".shipment_orders (id text primary key)`);
    await org.query(
      `create table "${schema}".users (email text not null, user_type text, role text, is_api_user boolean not null default false, is_active boolean not null default true)`,
    );
    for (const person of [member, guest, viewer])
      await org.query(
        `insert into "${schema}".users (email, user_type, role) values ($1, 'Owner', 'admin')`,
        [emailOf(person)],
      );
    await org.query(
      `insert into core.wms_tenants (org_id, schema_name, status, created_at) values ($1, $2, 'active', now())`,
      [org.orgId, schema],
    );
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await bridgePool?.end().catch(() => undefined);
    if (org) {
      await org.query('delete from core.wms_tenants where org_id = $1', [org.orgId]).catch(() => undefined);
      await org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
      await org.destroy();
    }
  });

  it('keeps a member whose warehouse row says Owner a Pulse admin while the warehouse app is on', async () => {
    await entitle('active');
    expect(await freshPulseAccess(member)).toMatchObject({ role: 'admin', source: 'wms', seesWages: true });
    // View only (a plan that ended) is enough.
    await entitle('canceled', 'stripe', '2001-01-01T00:00:00Z');
    expect(await freshPulseAccess(member)).toMatchObject({ role: 'admin', source: 'wms', seesWages: true });
  });

  it('does not honor the warehouse row when the warehouse app is locked or was never bought', async () => {
    await entitle(null);
    expect(await freshPulseAccess(member)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
    await entitle('canceled', 'manual');
    expect(await freshPulseAccess(member)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
    await expect(requirePulse(member, 'roles:manage')).rejects.toThrow();
  });

  it('never makes an org guest or viewer a Pulse admin from a warehouse row', async () => {
    await entitle('active');
    for (const ctx of [guest, viewer]) {
      expect(await freshPulseAccess(ctx)).toMatchObject({ role: 'none', source: 'org', seesWages: false });
      await expect(requirePulse(ctx, 'roles:manage')).rejects.toThrow();
    }
  });

  it('People and roles reads the same rule, and an explicit row stays as it is', async () => {
    await entitle('active');
    const byId = async () => new Map((await listMemberRoles(owner)).map((row) => [row.id, row]));
    let rows = await byId();
    expect(rows.get(member.userId)).toMatchObject({ role: 'admin', source: 'wms' });
    expect(rows.get(guest.userId)).toMatchObject({ role: 'none', source: 'org' });
    expect(rows.get(viewer.userId)).toMatchObject({ role: 'none', source: 'org' });
    await entitle(null);
    rows = await byId();
    expect(rows.get(member.userId)).toMatchObject({ role: 'none', source: 'org' });

    await setMemberRole(owner, member.userId, { role: 'manager' });
    expect(await freshPulseAccess(member)).toMatchObject({ role: 'manager', source: 'explicit' });
  });

  it('the bridge resolves the same role as Pulse, whatever the allow-all switch and the environment say', async () => {
    // No warehouse entitlement row: only the allow-all rule can let the warehouse row count.
    await entitle(null);
    const person = await org.member('member', 'Warehouse Owner Parity');
    await org.query(`insert into "${schema}".users (email, user_type, role) values ($1, 'Owner', 'admin')`, [
      emailOf(person),
    ]);
    bridgePool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
    const bridgeDb = drizzle(bridgePool) as unknown as BridgeExecutor;
    const cases: { switch: string | undefined; nodeEnv: string; role: string; source: string }[] = [
      // F-108: left unset, the gate is enforced in every environment.
      { switch: undefined, nodeEnv: 'test', role: 'none', source: 'org' },
      { switch: undefined, nodeEnv: 'development', role: 'none', source: 'org' },
      { switch: undefined, nodeEnv: 'production', role: 'none', source: 'org' },
      { switch: '1', nodeEnv: 'production', role: 'admin', source: 'wms' },
      { switch: '0', nodeEnv: 'test', role: 'none', source: 'org' },
    ];
    for (const one of cases) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', one.switch);
      vi.stubEnv('NODE_ENV', one.nodeEnv);
      const pulse = await freshPulseAccess(person);
      const bridge = await resolvePulseAccess(bridgeDb, { orgId: person.orgId, userId: person.userId });
      expect({ ...one, role: pulse.role, source: pulse.source }).toEqual(one);
      expect({ ...one, role: bridge.role, source: bridge.source }).toEqual(one);
    }
  });
});
