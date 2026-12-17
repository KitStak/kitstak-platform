import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';

// Substitute session identity and optional ranking signals only. Use real Core
// reads, Portal page gates and search ranking within a rolled-back fixture.
const state = vi.hoisted(() => ({
  session: false,
  userId: '',
  orgId: '',
  role: 'owner',
  search: true,
  db: null as unknown,
}));
vi.mock('@/server/session', () => ({
  getSessionFromHeaders: async () => (state.session ? { user: { id: state.userId } } : null),
}));
vi.mock('@/server/db', () => ({
  get db() {
    return state.db;
  },
}));
vi.mock('@/server/orgs', () => ({
  listUserOrgs: async () => [],
  resolveActiveOrg: async () => ({ id: state.orgId, slug: 'fixture', roleString: state.role }),
}));
vi.mock('@kitstak/billing/server', () => ({ enforceRateLimit: async () => true }));
vi.mock('@/server/entitlements', () => ({
  getOrgPlan: async () => ({ modules: [], controls: { search: state.search } }),
}));
vi.mock('@/server/billing/context', () => ({ getBillingContext: async () => null }));
vi.mock('@/server/search/app-urls', () => ({ appUrls: () => ({}) }));
vi.mock('@/server/search/db', () => ({
  getSearchDb: () => state.db,
  timeLimited: (_: unknown, source: unknown) => source,
}));
vi.mock('@/server/search/picks', () => ({
  loadPickStats: async () => [],
  loadShortcuts: async () => new Set(),
}));
vi.mock('@/server/search/completions', () => ({ loadCompletion: async () => null }));

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal search requires DATABASE_URL');
it.skipIf(!connectionString)(
  'T-08 search hides the invitation immediately after Core revocation',
  async () => {
    // Dynamic imports can outlast pg's default idle timeout. Keep the transaction on the same connection.
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    const orgId = randomUUID(),
      userId = randomUUID();
    try {
      await pool.query('begin');
      Object.assign(state, { orgId, userId, db: createPgDb(pool) });
      const { POST } = await import('./route');
      const search = () =>
        POST(
          new Request('http://localhost:3300/api/search', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ q: 'Invite a teammate' }),
          }),
        );
      await pool.query(
        "insert into core.organization(id,name,slug,created_at) values ($1,'Search',$2,now())",
        [orgId, orgId],
      );
      await pool.query(
        'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
        [userId, 'Member', userId + '@example.test'],
      );
      await pool.query(
        "insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,'owner',now())",
        [randomUUID(), orgId, userId],
      );
      expect((await search()).status).toBe(401);
      state.session = true;
      const visible = async (expected: boolean) => {
        const res = await search();
        expect(res.status).toBe(200);
        const answer = await res.json();
        expect(answer.ok).toBe(true);
        expect(JSON.stringify(answer.results).includes('Invite a teammate')).toBe(expected);
      };
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
      await visible(true);
      state.search = false;
      await visible(false);
      state.search = true;
      state.role = 'billing';
      await visible(false);
      state.role = 'owner';
      await pool.query(
        "insert into core.role_cutover(org_id,app) values ($1,'core') on conflict do nothing",
        [orgId],
      );
      await pool.query(
        "insert into core.member_roles(org_id,user_id,app,template) values ($1,$2,'core','core.owner') on conflict do nothing",
        [orgId, userId],
      );
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
      await visible(true);
      await pool.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='core'", [
        orgId,
        userId,
      ]);
      await visible(false);
    } finally {
      vi.unstubAllEnvs();
      await pool.query('rollback');
      await pool.end();
    }
  },
  90000,
);
