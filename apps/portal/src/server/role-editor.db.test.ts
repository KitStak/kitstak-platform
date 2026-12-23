/**
 * DB-08: two owners change one person's roles at the same moment through the Portal role editor. A role is a
 * row that is added or taken away, never edited, so no save can overwrite another: the same change lands
 * once, and two different changes never leave half of either. The session and the plan are replaced; the
 * grants, the locks and the writes are the real ones.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal role editor tests require DATABASE_URL');

const state = vi.hoisted(() => ({ orgId: '', caller: (): string => '' }));
vi.mock('./session', () => ({
  getSession: async () => ({ user: { id: state.caller() }, session: { createdAt: new Date() } }),
}));
vi.mock('./orgs', () => ({ resolveActiveOrg: async () => ({ id: state.orgId }) }));
vi.mock('./entitlements', () => ({
  getOrgPlan: async () => ({
    disabled: new Set(),
    modules: [{ module: 'projects', entitled: true, plan: { access: 'full' } }],
  }),
}));

describe.skipIf(!connectionString)('two owners edit the same roles (DB-08)', () => {
  const pool = new pg.Pool({ connectionString, max: 3 });
  const orgId = randomUUID();
  const [first, second, target] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const as = new AsyncLocalStorage<string>();

  const change = async (caller: string, fields: Record<string, string>): Promise<boolean> => {
    const { changeRole } = await import('./role-editor');
    const form = new FormData();
    for (const [key, value] of Object.entries({ orgId, app: 'projects', userId: target, ...fields }))
      form.set(key, value);
    // The page answers a thrown error the same way (`roles/page.tsx`).
    return as.run(caller, () => changeRole(form).catch(() => false));
  };
  const assign = (caller: string, role: string) =>
    change(caller, { operation: 'assign', role, project: 'all' });
  const roles = async () =>
    (
      await pool.query<{ id: string; template: string; granted_by: string }>(
        "select id, template, granted_by from core.member_roles where org_id = $1 and user_id = $2 and app = 'projects' order by template",
        [orgId, target],
      )
    ).rows;

  beforeAll(async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,projects');
    state.orgId = orgId;
    state.caller = () => as.getStore() ?? '';
    await pool.query(
      "insert into core.organization(id,name,slug,created_at) values ($1,'Role race',$2,now())",
      [orgId, `portal-role-race-${orgId.slice(0, 8)}`],
    );
    for (const [id, role] of [
      [first, 'owner'],
      [second, 'owner'],
      [target, 'member'],
    ] as const) {
      await pool.query(
        'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
        [id, 'Role Race', `${id}@portal-test.example`],
      );
      await pool.query(
        'insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,$4,now())',
        [randomUUID(), orgId, id, role],
      );
    }
    for (const owner of [first, second])
      for (const app of ['core', 'projects'])
        await pool.query(
          'insert into core.member_roles(org_id,user_id,app,template) values ($1,$2,$3,$4) on conflict do nothing',
          [orgId, owner, app, `${app}.owner`],
        );
  }, 60_000);

  beforeEach(async () => {
    await pool.query(
      "delete from core.member_roles where org_id = $1 and user_id = $2 and app = 'projects'",
      [orgId, target],
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await pool.query('delete from core.organization where id = $1', [orgId]);
    await pool.query('delete from core."user" where id = any($1::uuid[])', [[first, second, target]]);
    await pool.end();
  });

  it('gives the same role once', async () => {
    const saved = await Promise.all([assign(first, 'projects.member'), assign(second, 'projects.member')]);
    expect(saved.filter(Boolean)).toHaveLength(1);
    expect(await roles()).toEqual([
      expect.objectContaining({ template: 'projects.member', granted_by: saved[0] ? first : second }),
    ]);
  });

  it('keeps exactly the changes it said it saved when the two differ', async () => {
    expect(await assign(first, 'projects.member')).toBe(true);
    const [held] = await roles();
    const [removed, added] = await Promise.all([
      change(first, { operation: 'remove', id: held!.id }),
      assign(second, 'projects.viewer'),
    ]);
    expect(removed || added).toBe(true);
    expect((await roles()).map((row) => row.template)).toEqual([
      ...(removed ? [] : ['projects.member']),
      ...(added ? ['projects.viewer'] : []),
    ]);
  });
});
