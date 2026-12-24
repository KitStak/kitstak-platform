/**
 * CFG-10, N-15 (CONFIGURATION_MATRIX.md 4.3): the names in the search box hints. A person tied to one
 * client, site or warehouse is an ordinary member (or warehouse person) of the organization and is
 * never shown the shared customer list; Pulse client names need a Pulse role. The roles are read from
 * the database the way the home page reads them.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launcherTiles } from '@/lib/launcher-access';
import { launcherGrants, readLauncherAppRoles } from './app-access';
import { searchHintAccess } from './search-hint-access';
import { getSearchHintNames } from './search-hints';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && (process.env.CI === 'true' || process.env.REQUIRE_DB === '1'))
  throw new Error('Portal search hint tests require DATABASE_URL');

describe.skipIf(!connectionString)('N-15: customer names in the search hints', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString, max: 2 });
  const orgId = randomUUID();
  const users: string[] = [];

  async function person(role: string, pulseRole: string | null): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await pool.query(
      'insert into core."user"(id,name,email,email_verified,created_at,updated_at) values ($1,$2,$3,true,now(),now())',
      [id, 'Hint Person', `${id}@portal-test.example`],
    );
    await pool.query(
      'insert into core.member(id,organization_id,user_id,role,created_at) values ($1,$2,$3,$4,now())',
      [randomUUID(), orgId, id, role],
    );
    if (pulseRole)
      await pool.query('insert into pulse.member_roles(org_id,user_id,role) values ($1,$2,$3)', [
        orgId,
        id,
        pulseRole,
      ]);
    return id;
  }
  async function namesFor(userId: string, roleString: string, plan = true): Promise<string[]> {
    const offered = (app: string) => app === 'pulse' && plan;
    const roles = await readLauncherAppRoles({ orgId, userId, roleString, wmsViewOnly: false }, offered);
    const grants = await launcherGrants(orgId, userId, offered);
    const tile = launcherTiles(offered, roles, grants, roleString)('pulse');
    const access = await searchHintAccess({ id: orgId, roleString }, userId, {
      live: tile.opens && tile.live,
      grants: grants.get('pulse'),
    });
    return [...(await getSearchHintNames(orgId, access)).customers].sort();
  }

  beforeAll(async () => {
    await pool.query(
      "insert into core.organization(id,name,slug,created_at) values ($1::uuid,'Hints',$1::text,now())",
      [orgId],
    );
    await pool.query('insert into pulse.settings(org_id) values ($1) on conflict do nothing', [orgId]);
    await pool.query("insert into core.customers(id,org_id,code,name) values ($1,$2,'SHR','Shared Co')", [
      randomUUID(),
      orgId,
    ]);
    await pool.query("insert into pulse.clients(org_id,code,name) values ($1,'PLS','Pulse Co')", [orgId]);
  }, 60_000);
  afterAll(async () => {
    await pool.query('delete from core.organization where id = $1', [orgId]);
    await pool.query('delete from core."user" where id = any($1)', [users]);
    await pool.end();
  });

  it.each(['member', 'viewer', 'guest', 'warehouse'])(
    'N-15: a %s with no Pulse role is shown no name at all',
    async (role) => {
      expect(await namesFor(await person(role, 'none'), role)).toEqual([]);
    },
  );

  it('N-15: a member with a Pulse role is shown Pulse clients, never the shared list', async () => {
    const id = await person('member', 'supervisor');
    expect(await namesFor(id, 'member')).toEqual(['Pulse Co']);
    expect(await namesFor(id, 'member', false)).toEqual([]);
  });

  it('N-15: an admin is shown the shared list, and Pulse clients only while Pulse is on the plan', async () => {
    const id = await person('admin', null);
    expect(await namesFor(id, 'admin')).toEqual(['Pulse Co', 'Shared Co']);
    expect(await namesFor(id, 'admin', false)).toEqual(['Shared Co']);
  });
});
