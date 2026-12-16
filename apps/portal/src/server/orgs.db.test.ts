import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { createPgDb } from '@kitstak/db/client-pg';
import type { Session } from './session';

const fixture = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/server/db', () => ({
  get db() {
    return fixture.db;
  },
}));
vi.mock('@/server/env', () => ({ env: {} }));
vi.mock('@/server/billing/runtime', () => ({ billingRuntime: () => ({}) }));
vi.mock('@kitstak/billing/server', () => ({ getPlanState: async () => null }));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  isDevAllowAll: () => false,
}));

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.REQUIRE_DB === '1' || process.env.CI === 'true'))
  throw Error('Portal organization tests need DATABASE_URL');
it.skipIf(!connectionString)(
  'T-08 suspended roles cannot enter Portal, become billing contacts or count toward onboarding',
  async () => {
    const pool = new pg.Pool({ connectionString, max: 1, idleTimeoutMillis: 0 });
    const id = randomUUID();
    const active = randomUUID();
    const suspended = [randomUUID(), randomUUID()];
    try {
      fixture.db = createPgDb(pool);
      const { getOrgOwner, listUserOrgs, isActiveOrgMember, listOrgMembers, resolveActiveOrg } =
        await import('./orgs');
      const { getSetupState } = await import('./onboarding');
      await pool.query('begin');
      await pool.query(
        "insert into core.organization(id,name,slug,created_at) values($1,'Portal',$2,now())",
        [id, id],
      );
      for (const [person, role] of [
        [suspended[0], 'DEACTIVATED:member,owner'],
        [suspended[1], 'owner, DeActivated:admin'],
        [active, 'member,owner'],
      ] as const) {
        await pool.query(
          'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
          [person, person, person + '@example.test'],
        );
        await pool.query(
          'insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,$3,$4)',
          [id, person, role, person === active ? new Date() : new Date(0)],
        );
      }
      expect((await getOrgOwner(id))?.name).toBe(active);
      expect((await listOrgMembers(id)).map((m) => m.userId)).toEqual([active]);
      expect(await isActiveOrgMember(active, id)).toBe(true);
      expect((await listUserOrgs(active))[0]?.roleString).toBe('member,owner');
      for (const userId of suspended) {
        expect(await listUserOrgs(userId)).toEqual([]);
        expect(await isActiveOrgMember(userId, id)).toBe(false);
        expect(
          await resolveActiveOrg({ user: { id: userId }, session: { activeOrganizationId: id } } as Session),
        ).toBeNull();
      }
      const inviteStatus = async () =>
        (await getSetupState({ id, slug: id }))?.steps.find((step) => step.key === 'invite_team')?.status;
      expect(await inviteStatus()).toBe('todo');
      await pool.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
        id,
        suspended[0],
      ]);
      expect(await inviteStatus()).toBe('done');
    } finally {
      await pool.query('rollback');
      await pool.end();
    }
  },
  120000,
);
